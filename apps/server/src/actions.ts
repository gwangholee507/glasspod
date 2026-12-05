// 조치의 공통 길입니다(docs/guides/T21.md). 요청 검사 → namespace 제한 → 대상 확인 → 쿠버네티스 호출 → 기록.
// 형식이 맞는 요청은 결과와 상관없이 저장소에 남기고, 다음 판단 주기의 SSE로 화면에 알립니다(결정 6, 12).
// 조치를 더할 때는 ACTION_KINDS·TARGET_KIND와 execute의 분기, kube-actions.ts의 호출을 더합니다.
// 트래픽에서 빼기(isolate-pod)와 격리된 Pod 삭제(delete-pod)는 docs/guides/T23.md,
// Deployment가 대상인 스케일 조정(scale-deployment)은 docs/guides/T24.md,
// 전체 재시작(restart-deployment)과 롤백(rollback-deployment)은 docs/guides/T29.md입니다.
import { randomUUID } from "node:crypto";
import { ApiException } from "@kubernetes/client-node";
import type {
  ActionActor,
  ActionErrorCode,
  ActionItem,
  ActionKind,
  ActionRequest,
  ActionRollback,
  ActionScale,
  ActionTarget,
  IsolationPlan,
  PodRef,
  PodStatus,
  RollbackPlan,
} from "@glasspod/protocol";
import type { ClusterState, DeploymentSummary, PodSummary } from "./cluster.js";
import { isNamespaceName } from "./config.js";
import { isolationPatch, planIsolation } from "./isolation.js";
import { describeError } from "./kube.js";
import type {
  KubeActions,
  KubeDeploymentObject,
  KubeReplicaSetObject,
} from "./kube-actions.js";
import { KUBE_ACTION_TIMEOUT_MS } from "./kube-actions.js";
import { log } from "./log.js";
import { podKey, podLabel } from "./pod-key.js";
import { planRollback, restartPatch } from "./rollout.js";
import type { Store } from "./store/store.js";

export const ACTION_KINDS = [
  "restart-pod",
  "isolate-pod",
  "delete-pod",
  "scale-deployment",
  "restart-deployment",
  "rollback-deployment",
] as const satisfies readonly ActionKind[];

// 조치마다 대상 종류입니다(T24 결정 5).
const TARGET_KIND: Record<ActionKind, ActionTarget["kind"]> = {
  "restart-pod": "pod",
  "isolate-pod": "pod",
  "delete-pod": "pod",
  "scale-deployment": "deployment",
  "restart-deployment": "deployment",
  "rollback-deployment": "deployment",
};

// 스케일 조정에서 고를 수 있는 replica 수의 상한입니다(T24 결정 2). 웹(apps/web/src/view/actionText.ts)과 같은 값입니다.
export const MAX_SCALE_REPLICAS = 20;

// 쿠버네티스 객체 이름 규칙(DNS-1123 subdomain)입니다. Pod 이름은 이것을 따릅니다.
const OBJECT_NAME_PATTERN = /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/;
const MAX_OBJECT_NAME_LENGTH = 253;
// 쿠버네티스 uid는 UUID(36자)입니다. 넉넉히 받습니다.
const MAX_UID_LENGTH = 128;
// 기록과 로그에 남기는 설명의 길이입니다(결정 10).
const MAX_DETAIL_LENGTH = 200;

export type ActionRequestParse =
  { ok: true; request: ActionRequest } | { ok: false; detail: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isActionKind(value: unknown): value is ActionKind {
  return ACTION_KINDS.some((kind) => kind === value);
}

function isObjectName(value: string): boolean {
  return (
    value.length <= MAX_OBJECT_NAME_LENGTH && OBJECT_NAME_PATTERN.test(value)
  );
}

function isUid(value: unknown): value is string {
  return (
    typeof value === "string" && value !== "" && value.length <= MAX_UID_LENGTH
  );
}

function isReplicaCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_SCALE_REPLICAS
  );
}

// POST /api/actions 본문을 검사합니다(결정 5). 모르는 필드는 무시합니다.
// replicas는 스케일 조정만 받고(0~20 정수, T24 결정 2), expectedReplicaSetUid는 롤백만 받으며(필수, T29 결정 5)
// 다른 조치에서는 무시합니다.
export function parseActionRequest(body: unknown): ActionRequestParse {
  if (!isRecord(body)) {
    return { ok: false, detail: "body must be a JSON object" };
  }
  const { action, target, expectedUid, replicas, expectedReplicaSetUid } = body;
  if (!isActionKind(action)) {
    return {
      ok: false,
      detail: `action must be one of: ${ACTION_KINDS.join(", ")}`,
    };
  }
  if (!isRecord(target)) {
    return { ok: false, detail: "target must be { namespace, name }" };
  }
  const { namespace, name } = target;
  if (typeof namespace !== "string" || !isNamespaceName(namespace)) {
    return { ok: false, detail: "target.namespace must be a namespace name" };
  }
  const kind = TARGET_KIND[action];
  if (typeof name !== "string" || !isObjectName(name)) {
    return { ok: false, detail: `target.name must be a ${kind} name` };
  }
  if (!isUid(expectedUid)) {
    return { ok: false, detail: `expectedUid must be the ${kind} uid` };
  }
  if (action === "rollback-deployment") {
    if (!isUid(expectedReplicaSetUid)) {
      return {
        ok: false,
        detail:
          "expectedReplicaSetUid must be the uid of the previous replicaset",
      };
    }
    return {
      ok: true,
      request: {
        action,
        target: { namespace, name },
        expectedUid,
        expectedReplicaSetUid,
      },
    };
  }
  if (action === "scale-deployment") {
    if (!isReplicaCount(replicas)) {
      return {
        ok: false,
        detail: `replicas must be an integer from 0 to ${MAX_SCALE_REPLICAS}`,
      };
    }
    return {
      ok: true,
      request: { action, target: { namespace, name }, expectedUid, replicas },
    };
  }
  return {
    ok: true,
    request: { action, target: { namespace, name }, expectedUid },
  };
}

export interface Failure {
  status: number;
  error: ActionErrorCode;
  detail: string;
  kubeStatus?: number;
}

// 쿠버네티스 호출 사이에 서버가 정한 실패입니다(새로 읽은 Pod가 바뀜, 뗄 라벨을 정하지 못함 등).
class ActionFailure extends Error {
  constructor(readonly failure: Failure) {
    super(failure.detail);
  }
}

function failureOf(error: unknown): Failure {
  return error instanceof ActionFailure ? error.failure : kubeFailure(error);
}

function truncate(text: string): string {
  return text.length > MAX_DETAIL_LENGTH
    ? `${text.slice(0, MAX_DETAIL_LENGTH)}…`
    : text;
}

// 쿠버네티스가 돌려준 Status 본문의 message입니다. 없으면 undefined입니다.
function statusMessage(body: unknown): string | undefined {
  let value: unknown = body;
  if (typeof body === "string") {
    try {
      value = JSON.parse(body);
    } catch {
      return body === "" ? undefined : body;
    }
  }
  if (isRecord(value) && typeof value["message"] === "string") {
    return value["message"];
  }
  return undefined;
}

// 쿠버네티스 호출 실패를 오류 코드로 바꿉니다(결정 6 ⑦).
export function kubeFailure(
  error: unknown,
  timeoutMs = KUBE_ACTION_TIMEOUT_MS,
): Failure {
  if (error instanceof ApiException) {
    const code = error.code;
    const detail = truncate(statusMessage(error.body) ?? `http ${code}`);
    if (code === 404) {
      return {
        status: 404,
        error: "target-not-found",
        detail,
        kubeStatus: code,
      };
    }
    if (code === 409) {
      return { status: 409, error: "target-changed", detail, kubeStatus: code };
    }
    if (code === 403) {
      return { status: 502, error: "kube-forbidden", detail, kubeStatus: code };
    }
    return { status: 502, error: "kube-error", detail, kubeStatus: code };
  }
  // AbortSignal.timeout은 TimeoutError, 그 밖의 중단은 AbortError로 옵니다.
  if (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  ) {
    return {
      status: 504,
      error: "kube-timeout",
      detail: `kubernetes did not answer in ${timeoutMs}ms`,
    };
  }
  return { status: 502, error: "kube-error", detail: describeError(error) };
}

export interface ActionOutcome {
  // HTTP 상태 코드입니다. 성공이면 200입니다.
  status: number;
  item: ActionItem;
}

// 트래픽에서 빼기 미리 보기의 결과입니다(T23 결정 10).
export type PlanOutcome =
  | { ok: true; uid: string; plan: IsolationPlan }
  | { ok: false; failure: Failure };

// 롤백 미리 보기의 결과입니다(T29 결정 15).
export type RollbackOutcome =
  | { ok: true; uid: string; plan: RollbackPlan }
  | { ok: false; failure: Failure };

// 새로 읽은 Deployment와 ReplicaSet으로 세운 롤백 계획입니다. 실행은 operations를 그대로 보냅니다.
interface FreshRollback {
  deployment: KubeDeploymentObject;
  plan: RollbackPlan;
  operations: object[];
}

// 새로 읽은 Pod로 세운 계획입니다. 실행은 이 resourceVersion으로 patch합니다.
interface FreshPlan {
  uid: string;
  resourceVersion: string;
  plan: IsolationPlan;
}

// execute가 기록에 더하는 것입니다.
type ExecuteResult = Pick<ActionItem, "isolation">;

// 실행 중에 알게 된 것입니다. 실패해도 기록에 남깁니다(스케일의 from, T24 결정 8. 롤백의 revision, T29 결정 17).
interface RunContext {
  scale?: ActionScale;
  rollback?: ActionRollback;
}

export interface ActionServiceOptions {
  // GLASSPOD_ACTION_NAMESPACES입니다(결정 2).
  actionNamespaces: readonly string[];
  cluster: ClusterState;
  // 쿠버네티스 연결 설정이 없으면(watch 꺼짐) undefined입니다.
  kube: KubeActions | undefined;
  store: Store;
  // 기록을 남긴 뒤 부릅니다. 다음 SSE changes에 넣습니다(결정 12).
  onRecorded?: (item: ActionItem) => void;
  // 지금 판단입니다. 트래픽에서 뺄 때 '격리할 때 판단'으로 주석에 남깁니다(T23 결정 5).
  statusOf?: (pod: PodRef) => PodStatus | undefined;
  // 지금 다른 Pod보다 높은 값의 이름입니다. 트래픽에서 뺄 때 주석에 남깁니다(T28 결정 21).
  outliersOf?: (pod: PodRef) => readonly string[];
  now?: () => number;
  newId?: () => string;
}

function changedFailure(detail: string): ActionFailure {
  return new ActionFailure({ status: 409, error: "target-changed", detail });
}

// 새로 읽은 Deployment가 화면이 확인한 것이고 배포가 일시 중지되지 않았는지 봅니다(T29 결정 6, 12).
async function readTarget(
  kube: KubeActions,
  deployment: PodRef,
  expectedUid: string,
): Promise<KubeDeploymentObject> {
  const object = await kube.readDeployment(
    deployment.namespace,
    deployment.name,
  );
  if (object.uid !== expectedUid) {
    throw changedFailure(`deployment uid is ${object.uid}, not ${expectedUid}`);
  }
  if (object.paused) {
    throw new ActionFailure(pausedFailure(deployment));
  }
  return object;
}

// Deployment 본체 patch가 422면(uid가 다름, test가 맞지 않음, 본문이 틀림) 다시 읽어 가립니다(T29 결정 10).
// sameSpec이면 spec이 바뀐 것(generation)도 '그사이 바뀜'입니다. 지워졌으면 다시 읽기의 404가 target-not-found가 됩니다.
async function patchOrExplain(
  kube: KubeActions,
  deployment: PodRef,
  before: KubeDeploymentObject,
  sameSpec: boolean,
  patch: () => Promise<void>,
): Promise<void> {
  try {
    await patch();
  } catch (error) {
    if (!(error instanceof ApiException && error.code === 422)) {
      throw error;
    }
    const after = await kube.readDeployment(
      deployment.namespace,
      deployment.name,
    );
    if (
      after.uid !== before.uid ||
      (sameSpec && after.generation !== before.generation)
    ) {
      throw changedFailure(
        "deployment changed while the server was patching it",
      );
    }
    throw error;
  }
}

function pausedFailure(deployment: PodRef): Failure {
  return {
    status: 409,
    error: "target-paused",
    detail: `deployment ${podLabel(deployment)} rollout is paused`,
  };
}

function isolatedFailure(pod: PodRef): Failure {
  return {
    status: 409,
    error: "target-isolated",
    detail: `pod ${podLabel(pod)} is already isolated (label glasspod/isolated=true)`,
  };
}

export class ActionService {
  private readonly options: ActionServiceOptions;
  private readonly now: () => number;
  private readonly newId: () => string;
  // 쿠버네티스를 부르는 중인 대상입니다(결정 6 ⑥).
  private readonly running = new Set<string>();

  constructor(options: ActionServiceOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? randomUUID;
  }

  get actionNamespaces(): readonly string[] {
    return this.options.actionNamespaces;
  }

  async run(
    request: ActionRequest,
    actor: ActionActor,
  ): Promise<ActionOutcome> {
    const requestedAt = this.now();
    const kind = TARGET_KIND[request.action];
    const { namespace, name } = request.target;
    const podSummary =
      kind === "pod"
        ? this.options.cluster.pods.get(namespace, name)
        : undefined;
    const context: RunContext = {};
    if (request.action === "scale-deployment") {
      // 실행할 때 붙어 있던 HPA를 기록에 남깁니다(T24 결정 8).
      const hpa = this.options.cluster.hpaOf(namespace, name);
      context.scale = {
        to: request.replicas ?? 0,
        ...(hpa === undefined ? {} : { hpa: hpa.name }),
      };
    }
    let failure =
      kind === "pod"
        ? this.check(request, podSummary)
        : this.checkDeployment(
            request,
            this.options.cluster.deployments.get(namespace, name),
          );
    let result: ExecuteResult = {};
    if (failure === undefined) {
      // Pod와 Deployment가 같은 이름이어도 겹치지 않게 종류를 붙입니다.
      const key = `${kind}:${podKey(request.target)}`;
      if (this.running.has(key)) {
        failure = {
          status: 409,
          error: "action-in-progress",
          detail: `another action is running on ${kind} ${podLabel(request.target)}`,
        };
      } else {
        this.running.add(key);
        try {
          result = await this.execute(request, actor, context);
        } catch (error) {
          failure = failureOf(error);
        } finally {
          this.running.delete(key);
        }
      }
    }

    const deployment =
      podSummary === undefined
        ? undefined
        : this.options.cluster.deploymentOf(podSummary);
    const item: ActionItem = {
      id: this.newId(),
      action: request.action,
      target: {
        kind,
        namespace,
        name,
        uid: request.expectedUid,
      },
      actor,
      requestedAt,
      finishedAt: this.now(),
      result: failure === undefined ? "succeeded" : "failed",
      ...(failure === undefined
        ? {}
        : {
            error: failure.error,
            detail: failure.detail,
            ...(failure.kubeStatus === undefined
              ? {}
              : { kubeStatus: failure.kubeStatus }),
          }),
      ...(podSummary?.replicaSet === undefined
        ? {}
        : { replicaSet: podSummary.replicaSet }),
      ...(deployment === undefined ? {} : { deployment }),
      ...(failure === undefined ? result : {}),
      ...(context.scale === undefined ? {} : { scale: context.scale }),
      ...(context.rollback === undefined ? {} : { rollback: context.rollback }),
    };

    await this.record(item);
    return { status: failure?.status ?? 200, item };
  }

  // namespace 제한과 쿠버네티스 연결입니다(결정 6 ①②). 모든 조치가 먼저 지납니다.
  private checkAccess(namespace: string): Failure | undefined {
    const allowed = this.options.actionNamespaces;
    if (!allowed.includes(namespace)) {
      return {
        status: 403,
        error: "action-not-allowed",
        detail:
          allowed.length === 0
            ? "actions are disabled (GLASSPOD_ACTION_NAMESPACES is empty)"
            : `namespace ${namespace} is not in GLASSPOD_ACTION_NAMESPACES (${allowed.join(",")})`,
      };
    }
    if (this.options.kube === undefined) {
      return {
        status: 503,
        error: "kube-unavailable",
        detail: "the server is not connected to kubernetes",
      };
    }
    return undefined;
  }

  // Pod 조치를 쿠버네티스에 보내기 전의 검사입니다(결정 6 ①~⑤). 통과하면 undefined입니다.
  private check(
    request: ActionRequest,
    summary: PodSummary | undefined,
  ): Failure | undefined {
    const { namespace, name } = request.target;
    const access = this.checkAccess(namespace);
    if (access !== undefined) {
      return access;
    }
    if (summary === undefined) {
      return {
        status: 404,
        error: "target-not-found",
        detail: `no pod ${namespace}/${name} in the cluster`,
      };
    }
    if (summary.uid !== request.expectedUid) {
      return {
        status: 409,
        error: "target-changed",
        detail: `pod uid is ${summary.uid}, not ${request.expectedUid}`,
      };
    }
    if (summary.terminating) {
      return {
        status: 409,
        error: "target-terminating",
        detail: `pod ${namespace}/${name} is already terminating`,
      };
    }
    // 격리 검사입니다(T23 결정 9). 삭제는 격리된 Pod만, 재시작·트래픽에서 빼기는 격리되지 않은 Pod만 받습니다.
    const isolated = summary.isolation !== undefined;
    if (request.action === "delete-pod" && !isolated) {
      return {
        status: 409,
        error: "target-not-isolated",
        detail: `pod ${namespace}/${name} is not isolated; only isolated pods can be deleted`,
      };
    }
    if (request.action !== "delete-pod" && isolated) {
      return isolatedFailure(request.target);
    }
    return undefined;
  }

  // Deployment 조치의 검사입니다(T24 결정 6: ①~④, 지워지는 중·격리 검사는 없음).
  // 전체 재시작과 롤백은 배포가 일시 중지되어 있으면 거부합니다(T29 결정 12, 13).
  private checkDeployment(
    request: ActionRequest,
    summary: DeploymentSummary | undefined,
  ): Failure | undefined {
    const { namespace, name } = request.target;
    const access = this.checkAccess(namespace);
    if (access !== undefined) {
      return access;
    }
    if (summary === undefined) {
      return {
        status: 404,
        error: "target-not-found",
        detail: `no deployment ${namespace}/${name} in the cluster`,
      };
    }
    if (summary.uid !== request.expectedUid) {
      return {
        status: 409,
        error: "target-changed",
        detail: `deployment uid is ${summary.uid}, not ${request.expectedUid}`,
      };
    }
    if (request.action !== "scale-deployment" && summary.paused) {
      return pausedFailure(request.target);
    }
    return undefined;
  }

  private async execute(
    request: ActionRequest,
    actor: ActionActor,
    context: RunContext,
  ): Promise<ExecuteResult> {
    const kube = this.options.kube;
    if (kube === undefined) {
      throw new Error("kubernetes is not connected");
    }
    switch (request.action) {
      case "restart-pod":
      case "delete-pod":
        await kube.deletePod(request.target, request.expectedUid);
        return {};
      case "isolate-pod": {
        const fresh = await this.freshPlan(
          kube,
          request.target,
          request.expectedUid,
        );
        await kube.patchPod(
          request.target,
          isolationPatch({
            resourceVersion: fresh.resourceVersion,
            plan: fresh.plan,
            at: this.now(),
            status: this.options.statusOf?.(request.target),
            actor,
            outliers: this.options.outliersOf?.(request.target) ?? [],
          }),
        );
        return {
          isolation: {
            labels: fresh.plan.labels,
            services: fresh.plan.services,
          },
        };
      }
      case "scale-deployment": {
        // 지금 replica 수를 읽어 기록의 from에 남기고, uid precondition을 넣어 바꿉니다(T24 결정 7).
        const { namespace, name } = request.target;
        const scale = await kube.readDeploymentScale(namespace, name);
        if (scale.uid !== request.expectedUid) {
          throw new ActionFailure({
            status: 409,
            error: "target-changed",
            detail: `deployment uid is ${scale.uid}, not ${request.expectedUid}`,
          });
        }
        const to = request.replicas ?? 0;
        context.scale = { ...context.scale, from: scale.replicas, to };
        await kube.patchDeploymentScale(
          namespace,
          name,
          request.expectedUid,
          to,
        );
        return {};
      }
      case "restart-deployment": {
        const { namespace, name } = request.target;
        const object = await readTarget(
          kube,
          request.target,
          request.expectedUid,
        );
        await patchOrExplain(kube, request.target, object, false, () =>
          kube.mergePatchDeployment(
            namespace,
            name,
            restartPatch(object.uid, this.now()),
          ),
        );
        return {};
      }
      case "rollback-deployment": {
        const { namespace, name } = request.target;
        const fresh = await this.freshRollback(
          kube,
          request.target,
          request.expectedUid,
        );
        const { plan } = fresh;
        // 화면에서 본 것으로만 되돌립니다(T29 결정 5).
        if (plan.replicaSet.uid !== request.expectedReplicaSetUid) {
          throw changedFailure(
            `the previous revision is now ${plan.toRevision} (replicaset ${plan.replicaSet.name})`,
          );
        }
        context.rollback = {
          fromRevision: plan.fromRevision,
          toRevision: plan.toRevision,
          replicaSet: plan.replicaSet.name,
        };
        await patchOrExplain(kube, request.target, fresh.deployment, true, () =>
          kube.jsonPatchDeployment(namespace, name, fresh.operations),
        );
        return {};
      }
    }
  }

  // 롤백 미리 보기입니다(T29 결정 15). 실행처럼 검사하되 기록하지 않습니다.
  async previewRollback(deployment: PodRef): Promise<RollbackOutcome> {
    const summary = this.options.cluster.deployments.get(
      deployment.namespace,
      deployment.name,
    );
    const failure = this.checkDeployment(
      {
        action: "rollback-deployment",
        target: deployment,
        expectedUid: summary?.uid ?? "",
      },
      summary,
    );
    if (failure !== undefined) {
      return { ok: false, failure };
    }
    const kube = this.options.kube;
    if (kube === undefined) {
      return {
        ok: false,
        failure: {
          status: 503,
          error: "kube-unavailable",
          detail: "the server is not connected to kubernetes",
        },
      };
    }
    try {
      const fresh = await this.freshRollback(kube, deployment, undefined);
      return { ok: true, uid: fresh.deployment.uid, plan: fresh.plan };
    } catch (error) {
      return { ok: false, failure: failureOf(error) };
    }
  }

  // Deployment와 그 namespace의 ReplicaSet을 새로 읽어 롤백 계획을 세웁니다(T29 결정 7, 8).
  private async freshRollback(
    kube: KubeActions,
    deployment: PodRef,
    expectedUid: string | undefined,
  ): Promise<FreshRollback> {
    const object = await kube.readDeployment(
      deployment.namespace,
      deployment.name,
    );
    if (expectedUid !== undefined && object.uid !== expectedUid) {
      throw changedFailure(
        `deployment uid is ${object.uid}, not ${expectedUid}`,
      );
    }
    const planned = planRollback(
      object,
      await kube.listReplicaSets(deployment.namespace),
    );
    if (!planned.ok) {
      throw new ActionFailure({
        status: 409,
        error: planned.error,
        detail: planned.detail,
      });
    }
    return {
      deployment: object,
      plan: planned.plan,
      operations: planned.operations,
    };
  }

  // 트래픽에서 빼기 미리 보기입니다(T23 결정 10). 실행처럼 검사하되 기록하지 않습니다.
  async previewIsolation(pod: PodRef): Promise<PlanOutcome> {
    const summary = this.options.cluster.pods.get(pod.namespace, pod.name);
    const failure = this.check(
      { action: "isolate-pod", target: pod, expectedUid: summary?.uid ?? "" },
      summary,
    );
    if (failure !== undefined) {
      return { ok: false, failure };
    }
    const kube = this.options.kube;
    if (kube === undefined) {
      return {
        ok: false,
        failure: {
          status: 503,
          error: "kube-unavailable",
          detail: "the server is not connected to kubernetes",
        },
      };
    }
    try {
      const fresh = await this.freshPlan(kube, pod, undefined);
      return { ok: true, uid: fresh.uid, plan: fresh.plan };
    } catch (error) {
      return { ok: false, failure: failureOf(error) };
    }
  }

  // Pod를 새로 읽고 ReplicaSet selector와 Service를 읽어 뗄 라벨을 정합니다(T23 결정 6~8).
  // expectedUid를 주면 지금 uid와 견줍니다. 실패는 ActionFailure나 쿠버네티스 오류로 던집니다.
  private async freshPlan(
    kube: KubeActions,
    pod: PodRef,
    expectedUid: string | undefined,
  ): Promise<FreshPlan> {
    const object = await kube.readPod(pod);
    if (expectedUid !== undefined && object.uid !== expectedUid) {
      throw new ActionFailure({
        status: 409,
        error: "target-changed",
        detail: `pod uid is ${object.uid}, not ${expectedUid}`,
      });
    }
    if (object.terminating) {
      throw new ActionFailure({
        status: 409,
        error: "target-terminating",
        detail: `pod ${podLabel(pod)} is already terminating`,
      });
    }
    if (object.isolated) {
      throw new ActionFailure(isolatedFailure(pod));
    }
    let replicaSet: KubeReplicaSetObject | undefined;
    if (object.replicaSet !== undefined) {
      try {
        replicaSet = await kube.readReplicaSet(
          pod.namespace,
          object.replicaSet,
        );
      } catch (error) {
        // ReplicaSet이 막 지워졌으면 컨트롤러가 없는 Pod로 봅니다. 그 밖의 오류는 그대로 던집니다.
        if (!(error instanceof ApiException && error.code === 404)) {
          throw error;
        }
      }
    }
    const services = await kube.listServices(pod.namespace);
    const planned = planIsolation({
      podLabels: object.labels,
      replicaSet:
        replicaSet === undefined
          ? undefined
          : {
              name: replicaSet.name,
              ...(replicaSet.deployment === undefined
                ? {}
                : { deployment: replicaSet.deployment }),
              ...(replicaSet.matchLabels === undefined
                ? {}
                : { matchLabels: replicaSet.matchLabels }),
            },
      services: services.map((service) => ({
        name: service.name,
        ...(service.selector === undefined
          ? {}
          : { selector: service.selector }),
      })),
    });
    if (!planned.ok) {
      throw new ActionFailure({
        status: 409,
        error: "cannot-isolate",
        detail: planned.detail,
      });
    }
    return {
      uid: object.uid,
      resourceVersion: object.resourceVersion,
      plan: planned.plan,
    };
  }

  // 저장소에 남기고 화면에 알린 뒤 로그 한 줄을 씁니다. 저장에 실패해도 조치 결과는 그대로 돌려줍니다.
  private async record(item: ActionItem): Promise<void> {
    try {
      await this.options.store.addAction(item);
    } catch (error) {
      log.warn("action not stored", { detail: describeError(error) });
    }
    try {
      this.options.onRecorded?.(item);
    } catch (error) {
      log.warn("action not streamed", { detail: describeError(error) });
    }
    const fields = {
      action: item.action,
      target: `${item.target.namespace}/${item.target.name}`,
      actor: item.actor.kind === "user" ? "user" : `rule:${item.actor.name}`,
      result: item.result,
      error: item.error,
      kubeStatus: item.kubeStatus,
      durationMs: item.finishedAt - item.requestedAt,
      removedLabels:
        item.isolation === undefined
          ? undefined
          : Object.entries(item.isolation.labels)
              .map(([key, value]) => `${key}=${value}`)
              .join(","),
      // 스케일 조정입니다(T24 결정 16). 읽기 전에 실패하면 from이 없어 '->5'입니다.
      replicas:
        item.scale === undefined
          ? undefined
          : `${item.scale.from ?? ""}->${item.scale.to}`,
      hpa: item.scale?.hpa,
      // 롤백입니다(T29 결정 17).
      revision:
        item.rollback === undefined
          ? undefined
          : `${item.rollback.fromRevision}->${item.rollback.toRevision}`,
      replicaSet: item.rollback?.replicaSet,
      detail: item.detail,
    };
    if (item.result === "succeeded") {
      log.info("action", fields);
    } else {
      log.warn("action", fields);
    }
  }
}
