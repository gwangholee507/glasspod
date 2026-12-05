// 쿠버네티스에서 받은 Pod·Deployment·ReplicaSet을 요약해 지금 상태로 들고 있습니다(docs/guides/T12.md '요약').
// 지워진 것은 바로 빼고, 이력은 들고 있지 않습니다. 지워진 Pod의 마지막 요약은 저장소가 30분 남깁니다(T11).
import type {
  V1Deployment,
  V1ObjectMeta,
  V1Pod,
  V1ReplicaSet,
  V2HorizontalPodAutoscaler,
} from "@kubernetes/client-node";
import type { PodIsolation } from "@glasspod/protocol";
import { readIsolation } from "./isolation.js";
import { REVISION_ANNOTATION, parseRevision } from "./rollout.js";

export interface PodTermination {
  container: string;
  reason: string;
  exitCode: number;
  finishedAt: string | undefined;
}

export interface PodSummary {
  namespace: string;
  name: string;
  uid: string;
  phase: string;
  ready: boolean;
  terminating: boolean;
  restarts: number;
  waiting: string | undefined;
  lastTermination: PodTermination | undefined;
  ip: string | undefined;
  // 이중 스택처럼 주소가 여럿이면 ip(status.podIP) 말고 다른 주소입니다. SDK 신원 확인이 씁니다(T25).
  otherIps?: string[];
  replicaSet: string | undefined;
  createdAt: string | undefined;
  // 트래픽에서 뺀 Pod만 있습니다(표시 라벨과 주석, docs/guides/T23.md 결정 12).
  isolation?: PodIsolation;
}

export interface DeploymentSummary {
  namespace: string;
  name: string;
  uid: string;
  desired: number;
  ready: number;
  available: number;
  // 아래 셋은 참일 때만 있습니다(docs/guides/T29.md 결정 14).
  paused?: true;
  recreate?: true;
  rolling?: true;
}

export interface ReplicaSetSummary {
  namespace: string;
  name: string;
  uid: string;
  deployment: string | undefined;
  revision: string | undefined;
  desired: number;
}

// HPA 요약입니다(docs/guides/T24.md 결정 9). target은 scaleTargetRef가 Deployment일 때만 그 이름입니다.
export interface HpaSummary {
  namespace: string;
  name: string;
  uid: string;
  target: string | undefined;
  minReplicas: number;
  maxReplicas: number;
}

// 바뀌었는지 비교하는 필드입니다. 이름·namespace·uid·createdAt은 같은 객체면 바뀌지 않습니다.
const POD_FIELDS = [
  "phase",
  "ready",
  "terminating",
  "restarts",
  "waiting",
  "lastTermination",
  "ip",
  "replicaSet",
  "isolation",
] as const satisfies readonly (keyof PodSummary)[];
const DEPLOYMENT_FIELDS = [
  "desired",
  "ready",
  "available",
  "paused",
  "recreate",
  "rolling",
] as const satisfies readonly (keyof DeploymentSummary)[];
const REPLICA_SET_FIELDS = [
  "deployment",
  "revision",
  "desired",
] as const satisfies readonly (keyof ReplicaSetSummary)[];
const HPA_FIELDS = [
  "target",
  "minReplicas",
  "maxReplicas",
] as const satisfies readonly (keyof HpaSummary)[];

// list 결과는 client-node가 날짜를 Date로 바꾸지만, watch로 온 객체는 JSON 그대로라 문자열입니다.
function isoTime(value: unknown): string | undefined {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return typeof value === "string" ? value : undefined;
}

function timeOf(value: string | undefined): number {
  const parsed = value === undefined ? NaN : Date.parse(value);
  return Number.isNaN(parsed) ? -Infinity : parsed;
}

// 이 객체를 관리하는 controller owner 가운데 정한 종류의 이름입니다.
function controllerName(
  metadata: V1ObjectMeta | undefined,
  kind: string,
): string | undefined {
  const owner = metadata?.ownerReferences?.find(
    (reference) => reference.controller === true && reference.kind === kind,
  );
  return owner?.name;
}

function identity(metadata: V1ObjectMeta | undefined): {
  namespace: string;
  name: string;
  uid: string;
} {
  return {
    namespace: metadata?.namespace ?? "",
    name: metadata?.name ?? "",
    uid: metadata?.uid ?? "",
  };
}

export function summarizePod(pod: V1Pod): PodSummary {
  const isolation = readIsolation(pod.metadata);
  const ip = pod.status?.podIP || undefined;
  const otherIps = (pod.status?.podIPs ?? []).flatMap((entry) =>
    entry.ip !== undefined && entry.ip !== ip ? [entry.ip] : [],
  );
  const statuses = pod.status?.containerStatuses ?? [];

  // 지금 끝나 있는 컨테이너(state)와 직전에 끝난 컨테이너(lastState) 가운데 가장 최근 것입니다.
  let lastTermination: PodTermination | undefined;
  for (const status of statuses) {
    for (const terminated of [
      status.state?.terminated,
      status.lastState?.terminated,
    ]) {
      if (terminated === undefined) {
        continue;
      }
      const candidate: PodTermination = {
        container: status.name,
        reason: terminated.reason ?? "Unknown",
        exitCode: terminated.exitCode,
        finishedAt: isoTime(terminated.finishedAt),
      };
      if (
        lastTermination === undefined ||
        timeOf(candidate.finishedAt) > timeOf(lastTermination.finishedAt)
      ) {
        lastTermination = candidate;
      }
    }
  }

  return {
    ...identity(pod.metadata),
    phase: pod.status?.phase ?? "Unknown",
    ready:
      pod.status?.conditions?.some(
        (condition) =>
          condition.type === "Ready" && condition.status === "True",
      ) ?? false,
    terminating: pod.metadata?.deletionTimestamp != null,
    restarts: statuses.reduce((sum, status) => sum + status.restartCount, 0),
    waiting: statuses.find((status) => status.state?.waiting?.reason)?.state
      ?.waiting?.reason,
    lastTermination,
    ip,
    ...(otherIps.length === 0 ? {} : { otherIps }),
    replicaSet: controllerName(pod.metadata, "ReplicaSet"),
    createdAt: isoTime(pod.metadata?.creationTimestamp),
    ...(isolation === undefined ? {} : { isolation }),
  };
}

// 롤아웃이 진행 중입니다: 컨트롤러가 마지막 변경을 아직 보지 않았거나, 새 템플릿의 Pod가 원하는 수보다 적거나,
// 옛 템플릿의 Pod가 남아 있습니다(docs/guides/T29.md 결정 14).
function isRolling(deployment: V1Deployment, desired: number): boolean {
  const status = deployment.status;
  const updated = status?.updatedReplicas ?? 0;
  return (
    (status?.observedGeneration ?? 0) <
      (deployment.metadata?.generation ?? 0) ||
    updated < desired ||
    (status?.replicas ?? 0) > updated
  );
}

export function summarizeDeployment(
  deployment: V1Deployment,
): DeploymentSummary {
  const desired = deployment.spec?.replicas ?? 1;
  return {
    ...identity(deployment.metadata),
    desired,
    ready: deployment.status?.readyReplicas ?? 0,
    available: deployment.status?.availableReplicas ?? 0,
    ...(deployment.spec?.paused === true ? { paused: true as const } : {}),
    ...(deployment.spec?.strategy?.type === "Recreate"
      ? { recreate: true as const }
      : {}),
    ...(isRolling(deployment, desired) ? { rolling: true as const } : {}),
  };
}

export function summarizeReplicaSet(
  replicaSet: V1ReplicaSet,
): ReplicaSetSummary {
  return {
    ...identity(replicaSet.metadata),
    deployment: controllerName(replicaSet.metadata, "Deployment"),
    revision: replicaSet.metadata?.annotations?.[REVISION_ANNOTATION],
    desired: replicaSet.spec?.replicas ?? 1,
  };
}

// HPA를 요약합니다. minReplicas가 없으면 쿠버네티스 기본값 1입니다.
// scaleTargetRef가 apps 그룹의 Deployment가 아니면(StatefulSet 등) target이 없습니다.
export function summarizeHpa(hpa: V2HorizontalPodAutoscaler): HpaSummary {
  const ref = hpa.spec?.scaleTargetRef;
  const group = ref?.apiVersion?.split("/")[0];
  return {
    ...identity(hpa.metadata),
    target:
      ref !== undefined && ref.kind === "Deployment" && group === "apps"
        ? ref.name
        : undefined,
    minReplicas: hpa.spec?.minReplicas ?? 1,
    maxReplicas: hpa.spec?.maxReplicas ?? 0,
  };
}

// 두 요약에서 값이 다른 필드 이름입니다. 객체 값(lastTermination)은 내용으로 비교합니다.
export function changedFields<T, K extends keyof T>(
  previous: T,
  next: T,
  fields: readonly K[],
): K[] {
  return fields.filter(
    (field) => JSON.stringify(previous[field]) !== JSON.stringify(next[field]),
  );
}

export type SetResult<K> =
  { kind: "added" } | { kind: "changed"; fields: K[] } | { kind: "unchanged" };

// namespace/이름으로 요약을 들고 있습니다. 넣은 순서대로 돕니다.
class SummaryMap<
  T extends { namespace: string; name: string },
  K extends keyof T,
> {
  private readonly items = new Map<string, T>();

  constructor(private readonly fields: readonly K[]) {}

  set(next: T): SetResult<K> {
    const key = `${next.namespace}/${next.name}`;
    const previous = this.items.get(key);
    this.items.set(key, next);
    if (previous === undefined) {
      return { kind: "added" };
    }
    const fields = changedFields(previous, next, this.fields);
    return fields.length === 0
      ? { kind: "unchanged" }
      : { kind: "changed", fields };
  }

  delete(namespace: string, name: string): T | undefined {
    const key = `${namespace}/${name}`;
    const previous = this.items.get(key);
    this.items.delete(key);
    return previous;
  }

  get(namespace: string, name: string): T | undefined {
    return this.items.get(`${namespace}/${name}`);
  }

  list(): T[] {
    return [...this.items.values()];
  }
}

export type PodField = (typeof POD_FIELDS)[number];
export type DeploymentField = (typeof DEPLOYMENT_FIELDS)[number];
export type ReplicaSetField = (typeof REPLICA_SET_FIELDS)[number];
export type HpaField = (typeof HPA_FIELDS)[number];

// watch가 채우는 클러스터의 지금 상태입니다. T13 상태 판단과 T14 조회 API가 읽습니다.
export class ClusterState {
  readonly pods = new SummaryMap<PodSummary, PodField>(POD_FIELDS);
  readonly deployments = new SummaryMap<DeploymentSummary, DeploymentField>(
    DEPLOYMENT_FIELDS,
  );
  readonly replicaSets = new SummaryMap<ReplicaSetSummary, ReplicaSetField>(
    REPLICA_SET_FIELDS,
  );
  readonly hpas = new SummaryMap<HpaSummary, HpaField>(HPA_FIELDS);
  // 지금 Pod watch가 정상인 namespace입니다.
  private readonly watchingPods = new Set<string>();

  // 처음 list가 끝나면 true, 실패해 다시 시작하는 동안은 false입니다. 받아 둔 Pod는 남습니다.
  setWatchingPods(namespace: string, watching: boolean): void {
    if (watching) {
      this.watchingPods.add(namespace);
    } else {
      this.watchingPods.delete(namespace);
    }
  }

  // 이 namespace에 없는 Pod를 '쿠버네티스에 없다'고 말할 수 있는지입니다(docs/guides/T25.md 결정 9).
  isWatchingPods(namespace: string): boolean {
    return this.watchingPods.has(namespace);
  }

  // Pod → ReplicaSet → Deployment. ReplicaSet을 아직 받지 못했거나 Deployment가 만든 것이 아니면 undefined입니다.
  deploymentOf(pod: PodSummary): string | undefined {
    if (pod.replicaSet === undefined) {
      return undefined;
    }
    return this.replicaSets.get(pod.namespace, pod.replicaSet)?.deployment;
  }

  // 이 Deployment의 ReplicaSet revision입니다. 큰 것부터이고, 첫째가 지금, 둘째가 롤백이 되돌릴 것입니다(T29 결정 14).
  revisionsOf(namespace: string, deployment: string): number[] {
    return this.replicaSets
      .list()
      .filter(
        (replicaSet) =>
          replicaSet.namespace === namespace &&
          replicaSet.deployment === deployment,
      )
      .flatMap((replicaSet) => parseRevision(replicaSet.revision) ?? [])
      .sort((a, b) => b - a);
  }

  // 이 Deployment를 겨냥한 HPA 가운데 이름순 첫째입니다(T24 결정 9). 없으면 undefined입니다.
  hpaOf(namespace: string, deployment: string): HpaSummary | undefined {
    return this.hpas
      .list()
      .filter((hpa) => hpa.namespace === namespace && hpa.target === deployment)
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))[0];
  }
}
