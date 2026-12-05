// 전체 재시작과 롤백의 버튼·서랍 글과 영향을 만드는 순수 함수입니다(docs/guides/T29.md 결정 18, 19, '서랍 문장').
import type {
  DeploymentItem,
  PodItem,
  RollbackChange,
  RollbackPlan,
} from "@glasspod/protocol";
import { impactRow, scaleBlockReason } from "./actionText.js";
import type { ImpactRow } from "./actionText.js";

// 서버(apps/server/src/rollout.ts의 RESTARTED_AT_ANNOTATION)와 같은 값입니다.
const RESTARTED_AT_ANNOTATION = "kubectl.kubernetes.io/restartedAt";

export const PAUSED_REASON =
  "배포가 일시 중지되어 있습니다(kubectl rollout resume 뒤에 실행합니다).";

// Deployment 카드의 '전체 재시작'을 끌 이유입니다. 누를 수 있으면 undefined입니다.
export function restartAllBlockReason(
  deployment: DeploymentItem,
  actionNamespaces: readonly string[] | undefined,
): string | undefined {
  return (
    scaleBlockReason(deployment, actionNamespaces) ??
    (deployment.paused ? PAUSED_REASON : undefined)
  );
}

// '롤백'을 끌 이유입니다. 이전 템플릿이 지금과 같은지는 서버의 미리 보기가 봅니다.
export function rollbackBlockReason(
  deployment: DeploymentItem,
  actionNamespaces: readonly string[] | undefined,
): string | undefined {
  return (
    restartAllBlockReason(deployment, actionNamespaces) ??
    (deployment.previousRevision === undefined
      ? "되돌릴 이전 revision이 없습니다."
      : undefined)
  );
}

export interface RolloutImpact {
  // 지금 이 Deployment의 Pod입니다. 격리된 Pod와 지워지는 중인 Pod는 뺍니다. 이름순입니다.
  pods: ImpactRow[];
  // 되돌릴 ReplicaSet에 이미 있어 그대로 남는 Pod 수입니다. 멈춘 롤아웃을 되돌릴 때 생깁니다.
  kept: number;
  // 새로 만들 Pod 수입니다. 원하는 replica 수에서 남는 수를 뺀 값입니다.
  added: number;
  // 이 Deployment에서 트래픽에서 뺀 Pod 수입니다. Deployment가 놓아주어 바뀌지 않습니다.
  isolated: number;
}

export function rolloutImpact(
  deployment: DeploymentItem,
  pods: readonly PodItem[],
  // 롤백이 되돌릴 ReplicaSet입니다. 전체 재시작은 새 ReplicaSet을 만들므로 없습니다.
  targetReplicaSet?: string,
): RolloutImpact {
  const inNamespace = pods.filter(
    (item) => item.pod.namespace === deployment.namespace,
  );
  const members = inNamespace
    .filter(
      (item) =>
        item.deployment === deployment.name &&
        item.kube !== undefined &&
        !item.kube.terminating &&
        item.kube.isolation === undefined,
    )
    .sort((a, b) => (a.pod.name < b.pod.name ? -1 : 1));
  const stays = (item: PodItem): boolean =>
    targetReplicaSet !== undefined &&
    item.kube?.replicaSet === targetReplicaSet;
  const kept = members.filter(stays).length;
  return {
    pods: members.map((item) =>
      stays(item)
        ? { ...impactRow(item), note: "그대로 남음" }
        : impactRow(item),
    ),
    kept,
    added: Math.max(deployment.desired - kept, 0),
    isolated: inNamespace.filter(
      (item) => item.kube?.isolation?.deployment === deployment.name,
    ).length,
  };
}

export interface RolloutText {
  steps: string[];
  warnings: string[];
  notice: string;
}

const DELETED_STEP =
  "지운 Pod는 Pod 목록의 '종료됨'에 30분 남아 기록을 볼 수 있습니다.";

// 새 템플릿으로 Pod를 바꾸는 '실행하면'의 둘째 줄입니다. rolling은 기본(RollingUpdate)일 때 문장입니다.
function replaceStep(
  deployment: DeploymentItem,
  rolling: string,
  creator: string,
): string {
  if (deployment.desired === 0) {
    return "replica가 0개라 지금 바뀌는 Pod가 없습니다. 다음에 늘리면 새 템플릿으로 만듭니다.";
  }
  return deployment.recreate
    ? `지금 Pod를 모두 지운 뒤 ${creator}이 새 Pod를 만듭니다.`
    : rolling;
}

// 전체 재시작·롤백 '실행하면'의 뒷줄입니다.
function tailSteps(isolated: number): string[] {
  return isolated > 0
    ? [
        `격리된 Pod ${isolated}개는 Deployment가 관리하지 않아 바뀌지 않고 그대로 남습니다.`,
      ]
    : [];
}

function rolloutWarnings(
  deployment: DeploymentItem,
  rolling: string,
  // 그대로 남는 Pod가 있으면 Recreate여도 트래픽을 받을 Pod가 있습니다.
  kept = 0,
): string[] {
  const warnings: string[] = [];
  if (deployment.rolling) {
    warnings.push(rolling);
  }
  if (deployment.recreate && deployment.desired > 0 && kept === 0) {
    warnings.push(
      "배포 방식이 Recreate라 새 Pod가 준비될 때까지 트래픽을 받을 Pod가 없습니다.",
    );
  }
  return warnings;
}

export function restartAllText(
  deployment: DeploymentItem,
  pods: readonly PodItem[],
): RolloutText {
  const { isolated } = rolloutImpact(deployment, pods);
  return {
    steps: [
      `Deployment ${deployment.name}의 Pod 템플릿에 재시작 시각 주석을 넣습니다(kubectl rollout restart와 같은 방식).`,
      replaceStep(
        deployment,
        "새 ReplicaSet이 새 Pod를 만들고, 준비되는 만큼 지금 Pod를 지웁니다.",
        "새 ReplicaSet",
      ),
      ...(deployment.desired === 0 ? [] : [DELETED_STEP]),
      ...tailSteps(isolated),
    ],
    warnings: rolloutWarnings(
      deployment,
      "지금 롤아웃이 진행 중입니다. 실행하면 그 위에 새 롤아웃을 시작합니다.",
    ),
    notice:
      "Pod를 지우면 메모리 상태와 처리 중이던 요청이 사라집니다. 원인을 조사하려면 먼저 snapshot을 받아 둡니다.",
  };
}

// 바뀌는 것이 재시작 시각 주석뿐이면 되돌려도 이미지와 설정이 같습니다.
export function onlyRestartAnnotation(
  changes: readonly RollbackChange[],
): boolean {
  const [first] = changes;
  return (
    changes.length === 1 &&
    first?.field === "annotation" &&
    first.key === RESTARTED_AT_ANNOTATION
  );
}

export function rollbackText(
  deployment: DeploymentItem,
  pods: readonly PodItem[],
  // 서버의 미리 보기입니다. 아직 받지 못했으면 undefined입니다.
  plan: RollbackPlan | undefined,
): RolloutText {
  const notice =
    "환경변수와 주석의 값은 화면에 보이지 않습니다. 매니페스트를 kubectl apply로 다시 적용하면 매니페스트의 템플릿으로 바뀝니다.";
  const impact = rolloutImpact(deployment, pods, plan?.replicaSet.name);
  const warnings = rolloutWarnings(
    deployment,
    "지금 롤아웃이 진행 중입니다. 실행하면 진행 중인 배포를 두고 이전 템플릿으로 되돌립니다.",
    impact.kept,
  );
  if (plan === undefined) {
    return {
      steps: ["서버에서 되돌릴 revision을 확인하는 중입니다."],
      warnings,
      notice,
    };
  }
  const replicaSet = `ReplicaSet ${plan.replicaSet.name}`;
  const { kept, added, isolated } = impact;
  return {
    steps: [
      `Deployment ${deployment.name}의 Pod 템플릿을 revision ${plan.toRevision}(${replicaSet})의 것으로 되돌립니다.`,
      kept > 0 && deployment.desired > 0
        ? `${replicaSet}에 이미 있는 Pod ${kept}개는 그대로 두고, ${added > 0 ? `${added}개를 더 만들면서 ` : ""}다른 Pod를 지웁니다.`
        : replaceStep(
            deployment,
            `${replicaSet}이 Pod를 만들고, 준비되는 만큼 지금 Pod를 지웁니다.`,
            replicaSet,
          ),
      `되돌린 템플릿은 새 revision 번호를 받습니다. 한 번 더 롤백하면 지금 버전(revision ${plan.fromRevision})으로 돌아옵니다.`,
      ...tailSteps(isolated),
    ],
    warnings: onlyRestartAnnotation(plan.changes)
      ? [
          ...warnings,
          "바뀌는 것은 재시작 시각 주석뿐입니다. 이미지와 설정은 같고 Pod만 다시 만듭니다.",
        ]
      : warnings,
    notice,
  };
}

export interface ChangeRow {
  key: string;
  // 어디가 바뀌는지입니다(예: 컨테이너 app 환경변수).
  label: string;
  // 바뀌는 것의 이름입니다(환경변수 이름, 라벨 키 등).
  name?: string;
  change: string;
  // 이미지만 값이 있습니다(결정 16).
  from?: string;
  to?: string;
}

const CHANGE_LABEL: Record<RollbackChange["change"], string> = {
  added: "생김",
  removed: "없어짐",
  changed: "바뀜",
};

function changePlace(change: RollbackChange): {
  label: string;
  name?: string | undefined;
} {
  const { container, field, key } = change;
  if (container !== undefined) {
    if (field === "image") {
      return { label: `컨테이너 ${container} 이미지` };
    }
    if (field === "env") {
      return { label: `컨테이너 ${container} 환경변수`, name: key };
    }
    return field === "container"
      ? { label: "컨테이너", name: container }
      : { label: `컨테이너 ${container} 설정`, name: field };
  }
  switch (field) {
    case "label":
      return { label: "Pod 라벨", name: key };
    case "annotation":
      return { label: "Pod 주석", name: key };
    case "template":
      return { label: "Pod 템플릿" };
    default:
      return { label: "Pod 설정", name: field };
  }
}

// 롤백 서랍의 '바뀌는 것' 한 줄입니다.
export function changeRow(change: RollbackChange): ChangeRow {
  const place = changePlace(change);
  return {
    key: `${change.container ?? ""}/${change.field}/${change.key ?? ""}`,
    label: place.label,
    ...(place.name === undefined ? {} : { name: place.name }),
    change: CHANGE_LABEL[change.change],
    ...(change.from === undefined ? {} : { from: change.from }),
    ...(change.to === undefined ? {} : { to: change.to }),
  };
}
