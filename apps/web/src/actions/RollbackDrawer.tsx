// 롤백 서랍입니다(docs/guides/T29.md 결정 5, 19, '서랍 문장'). 열 때 서버에 되돌릴 이전 revision과 바뀌는 것을 묻고,
// 서랍을 연 때의 Deployment uid와 미리 보기에서 본 ReplicaSet uid로 실행합니다.
import type {
  DeploymentItem,
  PodItem,
  PodRef,
  RollbackPlanBody,
} from "@glasspod/protocol";
import { useEffect, useState } from "react";
import { getRollbackPlan, runAction } from "../api/actions.js";
import type { ApiResult } from "../api/client.js";
import { HexagonIcon, RollbackIcon } from "../ui/icons.js";
import { errorSentence, formatActionTime } from "../view/actionText.js";
import {
  PAUSED_REASON,
  changeRow,
  rollbackText,
  rolloutImpact,
} from "../view/rolloutText.js";
import { ActionDrawer } from "./ActionDrawer.js";
import type { DrawerPhase } from "./ActionDrawer.js";
import {
  RolloutImpactRows,
  TARGET_CHANGED,
  deploymentFacts,
} from "./RolloutParts.js";

export function RollbackDrawer({
  target,
  deployment,
  pods,
  onClose,
}: {
  target: PodRef;
  // 지금 목록의 이 Deployment입니다. 지워져 목록에서 빠지면 undefined입니다.
  deployment: DeploymentItem | undefined;
  pods: readonly PodItem[];
  onClose: () => void;
}) {
  const [opened] = useState(deployment);
  const [phase, setPhase] = useState<DrawerPhase>({ kind: "ready" });
  const [plan, setPlan] = useState<ApiResult<RollbackPlanBody>>();
  const [frozen, setFrozen] = useState<
    { deployment: DeploymentItem; pods: readonly PodItem[] } | undefined
  >(undefined);

  // 열 때 한 번 미리 보기를 묻습니다. 닫으면 기다리던 요청을 끊습니다.
  useEffect(() => {
    const controller = new AbortController();
    void getRollbackPlan(target, controller.signal).then((result) => {
      if (!controller.signal.aborted) {
        setPlan(result);
      }
    });
    return () => controller.abort();
  }, [target]);

  const locked = phase.kind === "running" || phase.kind === "succeeded";
  const shown =
    (locked ? frozen?.deployment : undefined) ?? deployment ?? opened;
  const shownPods = (locked ? frozen?.pods : undefined) ?? pods;
  const body = plan?.ok === true ? plan.data : undefined;
  const failed = plan !== undefined && !plan.ok;
  const text =
    shown === undefined
      ? undefined
      : rollbackText(shown, shownPods, body?.plan);

  const blocked = locked
    ? undefined
    : opened === undefined ||
        deployment === undefined ||
        deployment.uid !== opened.uid
      ? TARGET_CHANGED
      : deployment.paused
        ? PAUSED_REASON
        : plan === undefined
          ? "서버에서 되돌릴 revision을 확인하는 중입니다."
          : !plan.ok
            ? `${errorSentence(plan.error, "deployment")} (${plan.detail})`
            : plan.data.uid !== opened.uid
              ? TARGET_CHANGED
              : deployment.revision !== undefined &&
                  deployment.revision !== plan.data.plan.fromRevision
                ? "미리 보기와 지금 revision이 다릅니다. 서랍을 닫고 다시 엽니다."
                : undefined;

  const run = () => {
    if (
      opened === undefined ||
      deployment === undefined ||
      body === undefined
    ) {
      return;
    }
    setFrozen({ deployment, pods });
    setPhase({ kind: "running" });
    void runAction({
      action: "rollback-deployment",
      target: { namespace: target.namespace, name: target.name },
      expectedUid: opened.uid,
      expectedReplicaSetUid: body.plan.replicaSet.uid,
    }).then((result) => {
      setPhase(
        result.ok
          ? { kind: "succeeded", item: result.data.action }
          : {
              kind: "failed",
              status: result.status,
              error: result.error,
              detail: result.detail,
            },
      );
    });
  };

  return (
    <ActionDrawer
      title="롤백"
      icon={<RollbackIcon className="size-4" />}
      targetName={target.name}
      targetKind="deployment"
      targetIcon={<HexagonIcon className="size-4" />}
      status={undefined}
      facts={deploymentFacts(target.namespace, shown)}
      input={<Changes body={body} failed={failed} />}
      steps={
        failed
          ? ["되돌릴 revision을 확인하지 못해 실행할 수 없습니다."]
          : (text?.steps ?? [])
      }
      impactTitle="지금 이 Deployment의 Pod"
      impact={
        <RolloutImpactRows
          impact={
            shown === undefined
              ? undefined
              : rolloutImpact(shown, shownPods, body?.plan.replicaSet.name)
          }
        />
      }
      warnings={text?.warnings ?? []}
      notice={text?.notice ?? ""}
      confirmLabel={
        body === undefined
          ? "롤백"
          : `revision ${body.plan.toRevision}(으)로 롤백`
      }
      blocked={blocked}
      phase={phase}
      onConfirm={run}
      onClose={onClose}
    />
  );
}

// '바뀌는 것' 칸입니다. 이미지만 값을 보이고 나머지는 이름만 보입니다(결정 16).
function Changes({
  body,
  failed,
}: {
  body: RollbackPlanBody | undefined;
  failed: boolean;
}) {
  return (
    <div>
      <h3 className="text-sm font-semibold text-slate-800">바뀌는 것</h3>
      {body === undefined ? (
        <p className="mt-2.5 text-[13px] text-slate-500">
          {failed
            ? "되돌릴 내용을 확인하지 못했습니다."
            : "서버에서 되돌릴 revision을 확인하는 중입니다."}
        </p>
      ) : (
        <>
          <p className="mt-1.5 text-[13px] text-slate-600">
            revision {body.plan.fromRevision} → revision {body.plan.toRevision}
            의 템플릿 · ReplicaSet{" "}
            <span className="font-mono text-xs break-all">
              {body.plan.replicaSet.name}
            </span>
            {body.plan.replicaSet.createdAt !== undefined &&
              ` (${formatActionTime(body.plan.replicaSet.createdAt, body.serverTime)}에 만듦)`}
          </p>
          <ul className="mt-2.5 divide-y divide-line rounded-xl border border-line">
            {body.plan.changes.map(changeRow).map((row) => (
              <li key={row.key} className="px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-[13px] text-slate-600">
                    {row.label}
                  </span>
                  {row.name !== undefined && (
                    <span className="font-mono text-xs break-all text-slate-900">
                      {row.name}
                    </span>
                  )}
                  <span className="ml-auto text-xs text-slate-500">
                    {row.change}
                  </span>
                </div>
                {row.to !== undefined && (
                  <p className="mt-1 font-mono text-xs break-all text-slate-900">
                    {row.from} → {row.to}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
