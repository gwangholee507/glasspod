// 서버 HTTP API의 본문 타입입니다. 서버가 만들고 웹 화면이 읽습니다(docs/guides/T17.md 결정 13).
// SDK–서버 메시지와 달리 JSON Schema 없이 손으로 쓴 타입입니다. 같은 저장소의 서버와 웹만 씁니다.
import type {
  EventLevel,
  MetricKind,
  PodRef,
} from "./generated/sdk-message.js";
import type { SnapshotData } from "./generated/snapshot.js";

// 실패했을 때의 공통 본문입니다. error는 짧은 코드, detail은 사람이 읽는 설명입니다.
export interface ApiErrorBody {
  error: string;
  detail: string;
}

// 조회 API(docs/guides/T14.md 결정 6)의 오류 코드입니다.
// pod-not-found: 판단이 없는 Pod, invalid-query: 잘못된 쿼리(namespace), not-found: 없는 /api 경로,
// too-many-streams: SSE 연결 상한, internal-error: 서버 예외,
// host-not-allowed: Host 헤더가 허용 목록에 없음(403, /health와 /agent 빼고 모든 HTTP 요청, docs/guides/T37.md)
export type QueryErrorCode =
  | "pod-not-found"
  | "invalid-query"
  | "not-found"
  | "too-many-streams"
  | "internal-error"
  | "host-not-allowed";

// GET /api/pods/:namespace/:name/snapshot 의 오류 코드입니다(docs/guides/T09.md 'HTTP 상태 코드').
// pod-not-found는 SDK 연결도 판단도 없는 Pod입니다(T14). 판단이 있으면 not-connected입니다.
export type SnapshotErrorCode =
  | "pod-not-found"
  | "not-connected"
  | "not-supported"
  | "busy"
  | "no-response"
  | "disconnected"
  | "sdk-error"
  | "invalid-response";

export interface SnapshotErrorBody extends ApiErrorBody {
  error: SnapshotErrorCode;
}

// 서버가 Pod마다 내리는 판단입니다(design.md 7.5, docs/guides/T13.md '판단 표'). 한 Pod에 여럿이 맞으면 앞쪽이 먼저입니다.
export type PodStatus =
  | "terminated"
  | "pod-failing"
  | "stalled"
  | "disconnected"
  | "restarted"
  | "not-ready"
  | "starting"
  | "no-sdk"
  | "ok";

// 판단마다 정해진 강조 수준입니다. 화면은 warning과 critical을 강조합니다.
export type PodSeverity = "none" | "warning" | "critical";

// snapshot을 받았을 때의 본문입니다. ts는 SDK가 답을 보낸 시각(SDK 시계), elapsedMs는 서버가 보낸 때부터 받을 때까지입니다.
export interface SnapshotBody {
  pod: PodRef;
  instanceId: string;
  ts: number;
  elapsedMs: number;
  snapshot: SnapshotData;
}

// ── 웹 화면용 조회 API(docs/guides/T14.md) ──
// 시각은 모두 epoch ms입니다. 따로 적지 않으면 서버 시계이고, ts만 SDK 시계입니다.
// 성공 본문의 serverTime은 응답을 만든 서버 시각입니다. 화면은 '몇 초째'를 이것으로 셉니다.

// 30분 안의 재시작입니다(docs/guides/T13.md 결정 7, 8).
export interface PodRestart {
  // 쿠버네티스가 알린 직전 컨테이너의 종료 시각, 없으면 새 instance가 붙은 시각입니다.
  at: number;
  // 쿠버네티스가 알린 종료 이유와 종료 코드입니다(예: OOMKilled 137).
  reason?: string;
  exitCode?: number;
  // 이 재시작으로 끝난 instance입니다. 원인 후보 event는 이 instance의 것입니다(docs/guides/T44.md 결정 2).
  // 새 instance가 붙은 뒤에는 SDK가 알려 준 직전 instance이고, 붙기 전에는 연결이 끊긴 채 남은 instance입니다.
  previousInstanceId?: string;
  // 새 instance가 아직 붙지 않았습니다. 참일 때만 있습니다.
  awaitingInstance?: true;
}

export interface PodTermination {
  container: string;
  reason: string;
  exitCode: number;
  // 쿠버네티스가 준 ISO 8601 문자열입니다.
  finishedAt?: string;
}

// 트래픽에서 뺀(격리한) Pod의 정보입니다(docs/guides/T23.md 결정 5, 12). 서버가 Pod의 라벨·주석에서 읽습니다.
// 표시 라벨(glasspod/isolated=true)이 있으면 격리된 Pod이고, 주석이 없거나 깨졌으면 그 필드만 없습니다.
export interface PodIsolation {
  // 격리한 시각(서버 시계)입니다.
  at?: number;
  // 뗀 라벨입니다(키 → 그때 값).
  labels: Record<string, string>;
  // 격리할 때의 판단입니다.
  status?: PodStatus;
  // 격리할 때 이 Pod를 관리하던 Deployment와 ReplicaSet입니다.
  deployment?: string;
  replicaSet?: string;
  actor?: ActionActor;
  // 격리할 때 같은 Deployment의 다른 Pod보다 높던 값의 이름입니다(PodOutlier.metric, docs/guides/T28.md 결정 21).
  // 없었으면 필드가 없습니다.
  outliers?: string[];
}

// 쿠버네티스 Pod 요약입니다(docs/guides/T12.md '요약'). 쿠버네티스에 없는 Pod는 항목에 없습니다.
export interface PodKube {
  uid: string;
  phase: string;
  ready: boolean;
  terminating: boolean;
  restarts: number;
  waiting?: string;
  lastTermination?: PodTermination;
  ip?: string;
  replicaSet?: string;
  // 쿠버네티스가 준 ISO 8601 문자열입니다.
  createdAt?: string;
  // 트래픽에서 뺀 Pod만 있습니다(T23).
  isolation?: PodIsolation;
}

// SDK 쪽 지금 상태입니다(docs/guides/T11.md). SDK가 붙은 적이 없는 Pod는 항목에 없습니다.
export interface PodSdk {
  connected: boolean;
  instanceId: string;
  // 예: node@0.1.0
  sdk: string;
  app?: { name: string; version?: string };
  // 이 instance가 처음 붙은 시각입니다.
  instanceSince: number;
  connectedAt: number;
  disconnectedAt?: number;
  // 지금 연결에서 마지막으로 metrics를 받은 시각입니다. 아직 없으면 없습니다.
  lastMetricsAt?: number;
  // 이 instance에서 seq 빈틈으로 빠진 메시지 수입니다.
  missed: number;
}

// 목록에 보이는 지표입니다(design.md 5.3). 그 지표를 받지 못했거나, 받은 지 3 × max(주기, 1000ms)보다
// 지났으면(요청이 끊긴 Pod의 요청 p99 등) 필드가 없습니다(docs/guides/T34.md 결정 4).
export interface PodListMetrics {
  // runtime.event_loop.lag_p99_ms 마지막 값
  eventLoopP99Ms?: number;
  // runtime.heap.used_bytes, runtime.heap.limit_bytes 마지막 값
  heapUsedBytes?: number;
  heapLimitBytes?: number;
  // http.requests.duration_p99_ms 마지막 값
  httpP99Ms?: number;
  // http.requests.errors_total의 최근 60초 증가량 합(서버가 받은 시각 기준)
  http5xxPerMinute?: number;
  // runtime.gc.time_ms(GC에 쓴 시간, ms)의 최근 60초 증가량 합. Java SDK만 보냅니다(docs/guides/T40.md).
  gcTimeMsPerMinute?: number;
}

// 같은 Deployment의 다른 Pod보다 눈에 띄게 높은 값입니다(docs/guides/T34.md 결정 1, 2, 11).
// 다른 Pod 값의 중앙값의 2배 이상이고 최소 차이 이상인 상태가 15초(지표 3주기) 이어지면 생깁니다.
export interface PodOutlier {
  // 비교한 값입니다. SDK gauge는 지표 이름, 5xx/분은 "http.requests.errors_total", 예외/분은 "event:error"입니다.
  metric: string;
  // 이 Pod의 값과 같은 Deployment의 다른 Pod 값의 중앙값입니다. 단위는 지표 그대로(ms, bytes),
  // 5xx와 예외는 최근 60초 동안의 개수(분당)입니다.
  value: number;
  peerMedian: number;
  // 비교한 다른 Pod 수입니다.
  peers: number;
  // 높은 상태가 시작된 시각(서버 시계)입니다. 강조는 그 뒤 15초가 지나야 생깁니다.
  since: number;
}

// 목록의 Pod 항목입니다. 판단 주기(1초)마다 다시 만들고, 바뀌면 SSE로 보냅니다.
export interface PodItem {
  pod: PodRef;
  // Pod를 만든 Deployment입니다. 쿠버네티스에서 지워진 Pod는 앞에서 알던 값입니다.
  deployment?: string;
  status: PodStatus;
  severity: PodSeverity;
  // 판단의 근거입니다(docs/guides/T13.md '판단 표').
  reason?: string;
  // 지금 판단이 시작된 시각입니다.
  since: number;
  restart?: PodRestart;
  kube?: PodKube;
  sdk?: PodSdk;
  metrics: PodListMetrics;
  // 같은 Deployment의 다른 Pod보다 높은 값입니다. 있을 때만 있습니다(T34). 판단(status)과 따로입니다.
  outliers?: PodOutlier[];
}

// 이 Deployment를 겨냥한 HPA입니다(docs/guides/T24.md 결정 3, 9). HPA는 수동으로 바꾼 replica 수를 다시 덮어씁니다.
export interface DeploymentHpa {
  name: string;
  minReplicas: number;
  maxReplicas: number;
}

// 쿠버네티스 Deployment 요약입니다.
export interface DeploymentItem {
  namespace: string;
  name: string;
  // 스케일 조정이 expectedUid로 보냅니다(T24 결정 5).
  uid: string;
  desired: number;
  ready: number;
  available: number;
  // 이 Deployment를 겨냥한 HPA가 있을 때만 있습니다(T24).
  hpa?: DeploymentHpa;
  // 아래 셋은 참일 때만 있습니다(docs/guides/T29.md 결정 14).
  // paused: 배포 일시 중지(spec.paused), recreate: 배포 방식이 Recreate, rolling: 롤아웃이 진행 중
  paused?: true;
  recreate?: true;
  rolling?: true;
  // watch한 ReplicaSet 가운데 revision이 가장 큰 것(지금)과 둘째(롤백이 되돌릴 것)입니다. 없으면 없습니다(T29).
  revision?: number;
  previousRevision?: number;
}

// GET /api/pods 본문이자 SSE의 pods 이벤트입니다.
export interface PodListBody {
  serverTime: number;
  // 거르지 않은 전체입니다. GLASSPOD_NAMESPACES 순서, 그 뒤 판단에만 있는 namespace를 이름순으로 둡니다.
  namespaces: string[];
  // 조치할 수 있는 namespace입니다(GLASSPOD_ACTION_NAMESPACES, docs/guides/T21.md 결정 2, 12). 비면 조치가 꺼져 있습니다.
  actionNamespaces: string[];
  deployments: DeploymentItem[];
  pods: PodItem[];
}

// 판단이 바뀐 기록입니다. 서버가 처음 판단한 Pod는 previous가 없습니다.
export interface PodStatusChange {
  pod: PodRef;
  at: number;
  status: PodStatus;
  severity: PodSeverity;
  reason?: string;
  previous?: PodStatus;
  deployment?: string;
}

// GET /api/status-changes 본문입니다. 최근 30분, 일어난 순서입니다.
export interface StatusChangesBody {
  serverTime: number;
  changes: PodStatusChange[];
}

// 지표의 마지막 값입니다.
export interface PodMetricValue {
  name: string;
  kind: MetricKind;
  value: number;
  // SDK가 보낸 시각(SDK 시계)과 서버가 받은 시각입니다.
  ts: number;
  receivedAt: number;
}

// SDK가 보낸 event입니다(design.md 7.3 event).
export interface PodEvent {
  instanceId: string;
  seq: number;
  // 일어난 시각(SDK 시계)과 서버가 받은 시각입니다.
  ts: number;
  receivedAt: number;
  level: EventLevel;
  name: string;
  message?: string;
  count: number;
  data?: Record<string, unknown>;
}

// SDK 연결 기록입니다(docs/guides/T11.md).
export interface PodConnection {
  instanceId: string;
  change: "connected" | "disconnected";
  at: number;
  // connected만: 직전에 본 instance와 다르면 true입니다. 서버가 처음 보는 Pod면 없습니다.
  newInstance?: boolean;
  sdk?: string;
  app?: { name: string; version?: string };
  // disconnected만: WebSocket 종료 코드입니다.
  code?: number;
}

// 쿠버네티스가 Pod에 대해 남긴 Event(core/v1)입니다(docs/guides/T19.md 결정 8). 같은 Event는 count만 늘어납니다.
export interface PodKubeEvent {
  uid: string;
  // Normal 또는 Warning입니다.
  type: string;
  reason: string;
  message?: string;
  count: number;
  // 쿠버네티스 시계입니다. 처음 일어난 시각(없을 수 있음)과 마지막으로 일어난 시각입니다.
  firstAt?: number;
  lastAt: number;
}

// GET /api/pods/:namespace/:name 본문입니다. 기록은 최근 30분입니다.
export interface PodDetailBody {
  serverTime: number;
  item: PodItem;
  // 지금 instance의 마지막 값 전부, 이름순입니다.
  values: PodMetricValue[];
  // 모든 instance의 event, 일어난 순서입니다.
  events: PodEvent[];
  // 재시작 원인 후보입니다. 직전 instance의 error·warn event를 error 먼저, 같은 수준은 늦은 것부터 5개
  // (docs/guides/T13.md 결정 9, T41.md 결정 1).
  restartCauses: PodEvent[];
  connections: PodConnection[];
  statusChanges: PodStatusChange[];
  // 이 Pod에 대한 쿠버네티스 Event입니다. 마지막으로 일어난 순서입니다(T19).
  kubeEvents: PodKubeEvent[];
  // 이 Pod(namespace·이름)에 한 조치 전부입니다. 30분이 아니라 서버가 남긴 만큼이고, 요청한 순서입니다(T21 결정 11).
  actions: ActionItem[];
  // 이 Pod가 조건에 맞아 발동한 자동 규칙 기록입니다. 서버가 남긴 만큼이고 발동한 순서입니다(T28 결정 17, 18).
  ruleFirings: RuleFiring[];
}

// ── 그래프용 시계열(docs/guides/T19.md 결정 5, 6) ──

// 요청한 지표입니다. 어느 Pod도 그 지표를 보내지 않았으면 kind가 없습니다.
export interface SeriesMetric {
  name: string;
  kind?: MetricKind;
}

// Pod 하나의 시계열입니다. values[i][j]는 metrics[i]의 times[j] 값입니다.
// 그 기록에 없는 지표는 null입니다. 끊긴 곳(instance가 바뀜, 또는 3주기보다 오래 빔)에는 값이 모두 null인 시각이 하나 들어 있습니다.
// counter는 같은 instance의 앞 점과 견준 초당 증가량이고, 앞 점이 없거나 리셋이면 null입니다.
export interface PodMetricSeries {
  pod: PodRef;
  // 서버가 받은 시각, 오래된 것부터입니다.
  times: number[];
  values: (number | null)[][];
}

// GET /api/pods/:namespace/:name/series?metrics=a,b 본문입니다.
export interface MetricSeriesBody {
  serverTime: number;
  // 기간의 시작(서버 시계)입니다. serverTime - 30분입니다.
  since: number;
  // 마지막 값이 serverTime보다 이만큼 넘게 앞이면 오래된 값입니다. 끊김 기준과 같은 3 × max(주기, 1000ms)입니다
  // (docs/guides/T46.md 결정 2).
  staleAfterMs: number;
  metrics: SeriesMetric[];
  // 이 Pod가 맨 앞, 그 뒤 같은 Deployment의 다른 Pod(쿠버네티스에서 지워진 Pod는 뺌, 이름순, 10개까지)입니다.
  pods: PodMetricSeries[];
}

// SSE(GET /api/stream)의 이벤트 이름입니다. 처음에 pods 한 번, 그 뒤 바뀐 것이 있을 때마다 changes입니다.
// ping은 조용할 때 15초마다 오고 data는 {}입니다. 화면이 연결이 멈춘 것을 알아채는 데 씁니다(docs/guides/T20.md 결정 2).
export type PodStreamEvent = "pods" | "changes" | "ping";

// SSE의 changes 이벤트입니다. 한 판단 주기의 변화를 한 번에 보냅니다.
export interface PodListChanges {
  serverTime: number;
  // 새로 생겼거나 바뀐 항목입니다. 같은 Pod의 항목을 통째로 바꿉니다.
  pods: PodItem[];
  removedPods: PodRef[];
  deployments: DeploymentItem[];
  removedDeployments: PodRef[];
  statusChanges: PodStatusChange[];
  // 앞 주기 뒤에 끝난 조치입니다(docs/guides/T21.md 결정 12). 요청한 순서입니다.
  actions: ActionItem[];
  // 앞 주기 뒤에 남긴 자동 규칙 기록입니다(docs/guides/T28.md 결정 18). 남긴 순서입니다.
  ruleFirings: RuleFiring[];
  // 규칙 파일 상태나 규칙 보기(지금 상태 포함)가 바뀌었을 때만 통째로 있습니다(T28 결정 18).
  rules?: RulesView;
  // namespace 목록이 바뀌었을 때만 있습니다.
  namespaces?: string[];
}

// ── 조치(docs/guides/T21.md) ──

// 조치 종류입니다.
// restart-pod: Pod 재시작(삭제 → 컨트롤러가 새로 만듦), isolate-pod: 트래픽에서 빼기(T23), delete-pod: 격리된 Pod 삭제(T23),
// scale-deployment: Deployment의 replica 수 바꾸기(T24), restart-deployment: 전체 재시작(T29),
// rollback-deployment: 바로 이전 revision의 Pod 템플릿으로 되돌리기(T29). 앞의 셋은 Pod, 뒤의 셋은 Deployment가 대상입니다.
export type ActionKind =
  | "restart-pod"
  | "isolate-pod"
  | "delete-pod"
  | "scale-deployment"
  | "restart-deployment"
  | "rollback-deployment";

// 조치 요청 본문이 틀렸을 때의 오류 코드입니다. 이 요청은 기록하지 않습니다.
// invalid-request: 본문이 JSON이 아니거나 모양이 틀림, 모르는 조치, Content-Type이 JSON이 아님(415)
export type ActionRequestErrorCode = "invalid-request";

// 기록하는 실패의 오류 코드입니다(결정 6). 검사하는 순서대로 적었습니다.
export type ActionErrorCode =
  | "action-not-allowed"
  | "kube-unavailable"
  | "target-not-found"
  | "target-changed"
  | "target-terminating"
  // T23: 격리된 Pod에 재시작·트래픽에서 빼기, 격리되지 않은 Pod에 삭제, 뗄 라벨을 정하지 못함
  | "target-isolated"
  | "target-not-isolated"
  | "cannot-isolate"
  // T29: 배포가 일시 중지된 Deployment, 되돌릴 이전 revision이 없음
  | "target-paused"
  | "no-previous-revision"
  | "action-in-progress"
  | "kube-forbidden"
  | "kube-error"
  | "kube-timeout";

export interface ActionErrorBody extends ApiErrorBody {
  error: ActionRequestErrorCode | ActionErrorCode;
}

// 조치를 실행한 쪽입니다. 화면에서 누른 조치는 user('개발자'), 자동 규칙(T28)은 rule입니다(결정 4).
export type ActionActor = { kind: "user" } | { kind: "rule"; name: string };

// 조치 대상입니다. uid는 화면이 확인한 대상의 uid(expectedUid)입니다. 대상 종류는 조치가 정합니다(T24 결정 5).
export interface ActionTarget {
  kind: "pod" | "deployment";
  namespace: string;
  name: string;
  uid: string;
}

// 스케일 조정의 기록입니다(T24 결정 8). to는 요청한 수, from은 서버가 실행할 때 읽은 수(읽기 전에 실패하면 없음),
// hpa는 실행할 때 이 Deployment를 겨냥하던 HPA 이름입니다.
export interface ActionScale {
  from?: number;
  to: number;
  hpa?: string;
}

// 롤백의 기록입니다(docs/guides/T29.md 결정 17). 되돌리기 전의 지금 revision, 되돌린 revision(쿠버네티스가 새 번호를 매기기 전),
// 그 ReplicaSet 이름입니다.
export interface ActionRollback {
  fromRevision: number;
  toRevision: number;
  replicaSet: string;
}

export type ActionResult = "succeeded" | "failed";

// 조치 기록입니다(결정 10). 서버 저장소도 이 모양 그대로 남깁니다.
export interface ActionItem {
  // 서버가 만든 UUID입니다.
  id: string;
  action: ActionKind;
  target: ActionTarget;
  actor: ActionActor;
  // 서버가 요청을 받은 시각과 결과가 정해진 시각입니다.
  requestedAt: number;
  finishedAt: number;
  result: ActionResult;
  // 실패만: 오류 코드, 서버나 쿠버네티스가 준 설명(200자까지), 쿠버네티스가 답한 HTTP 상태 코드입니다.
  error?: ActionErrorCode;
  detail?: string;
  kubeStatus?: number;
  // 재시작·트래픽에서 빼기: 실행할 때 그 Pod를 관리하던 ReplicaSet과 Deployment입니다.
  replicaSet?: string;
  deployment?: string;
  // 트래픽에서 빼기 성공: 실제로 뗀 라벨과 이 Pod를 고르던 Service입니다(T23 결정 11).
  isolation?: { labels: Record<string, string>; services: string[] };
  // 스케일 조정만: 성공·실패 모두 있습니다(T24 결정 8).
  scale?: ActionScale;
  // 롤백만: 서버가 되돌릴 계획을 세운 뒤에만 있습니다(T29 결정 17).
  rollback?: ActionRollback;
}

// 트래픽에서 빼기의 계획입니다(T23 결정 6, 10). 실행할 때도 같은 규칙으로 다시 계산합니다.
export interface IsolationPlan {
  // 뗄 라벨입니다(키 → 지금 값).
  labels: Record<string, string>;
  // 이 Pod를 고르는 Service입니다. 이름순입니다.
  services: string[];
  // 대신할 Pod를 만들 ReplicaSet과 그 Deployment입니다. 컨트롤러가 없는 Pod면 없습니다.
  replicaSet?: string;
  deployment?: string;
}

// GET /api/pods/:namespace/:name/isolation-plan 성공 본문입니다. uid는 계산할 때 읽은 Pod의 uid입니다.
export interface IsolationPlanBody {
  serverTime: number;
  pod: PodRef;
  uid: string;
  plan: IsolationPlan;
}

// 롤백하면 바뀌는 것 하나입니다(docs/guides/T29.md 결정 16). 환경변수와 주석의 값은 담지 않습니다.
export interface RollbackChange {
  // 컨테이너(initContainers 포함)의 변화면 컨테이너 이름입니다.
  container?: string;
  // image, env, label, annotation, container(컨테이너 자체), 그 밖은 바뀌는 필드 이름(resources, command, volumes 등)입니다.
  field: string;
  // env는 변수 이름, label·annotation은 키입니다.
  key?: string;
  // 되돌리면 생기는 일입니다.
  change: "added" | "removed" | "changed";
  // field가 image일 때만: 지금 이미지와 되돌릴 이미지입니다.
  from?: string;
  to?: string;
}

// 롤백의 계획입니다(T29 결정 15). 실행할 때도 같은 규칙으로 다시 계산합니다.
export interface RollbackPlan {
  // 지금 revision과 되돌릴(바로 이전) revision입니다.
  fromRevision: number;
  toRevision: number;
  // 되돌릴 Pod 템플릿을 가진 ReplicaSet입니다. createdAt은 만든 시각(ms)입니다.
  replicaSet: { name: string; uid: string; createdAt?: number };
  changes: RollbackChange[];
}

// GET /api/deployments/:namespace/:name/rollback-plan 성공 본문입니다. uid는 계산할 때 읽은 Deployment의 uid입니다.
export interface RollbackPlanBody {
  serverTime: number;
  deployment: PodRef;
  uid: string;
  plan: RollbackPlan;
}

// POST /api/actions 본문입니다.
export interface ActionRequest {
  action: ActionKind;
  // Pod 조치는 Pod, 그 밖의 조치는 Deployment의 namespace와 이름입니다.
  target: { namespace: string; name: string };
  // 화면이 확인한 대상(Pod 또는 Deployment)의 uid입니다(결정 7). 지금 uid와 다르면 409 target-changed입니다.
  expectedUid: string;
  // 스케일 조정만: 바꿀 replica 수(0~20 정수, T24 결정 2)입니다. 다른 조치는 무시합니다.
  replicas?: number;
  // 롤백만(필수): 미리 보기에서 본 이전 ReplicaSet의 uid입니다. 지금의 이전 revision이 다르면 409 target-changed입니다(T29 결정 5).
  expectedReplicaSetUid?: string;
}

// POST /api/actions 성공 본문입니다.
export interface ActionBody {
  serverTime: number;
  action: ActionItem;
}

// GET /api/actions 본문입니다. 서버가 남긴 전부(최근 1,000건), 요청한 순서입니다(결정 3, 11).
export interface ActionsBody {
  serverTime: number;
  actions: ActionItem[];
}

// ── 자동 규칙(docs/guides/T28.md) ──
// 규칙은 ConfigMap의 YAML(packages/protocol/schema/rules.schema.json)이고, 아래는 서버가 읽어 바꾼 모양입니다.
// 시간은 ms입니다. 화면은 보여 주기만 하고 고치지 않습니다(D5).

// off: 보지 않음, notify: 알림만(실행했을 것을 기록), auto: 자동 실행
export type RuleMode = "off" | "notify" | "auto";

// 조건 하나입니다(결정 4, 11). metric의 threshold와 compare는 YAML의 above·below입니다.
export type RuleCondition =
  | { signal: "status"; statuses: PodStatus[]; forMs: number }
  | { signal: "outlier"; metric: string; forMs: number }
  | {
      signal: "metric";
      metric: string;
      compare: "above" | "below";
      threshold: number;
      forMs: number;
    };

// 조치 하나입니다(결정 6). scale은 지금 원하는 수에 by를 더하고 min~max로 자릅니다.
export type RuleAction =
  | { kind: "restart" }
  | { kind: "isolate" }
  | { kind: "scale"; by: number; min?: number; max?: number };

// 규칙 파일에서 읽은 규칙입니다. 파일의 순서입니다.
export interface RuleDefinition {
  name: string;
  mode: RuleMode;
  description?: string;
  target: { namespace: string; deployment: string };
  when: RuleCondition[];
  action: RuleAction;
  cooldownMs: number;
  maxPerHour?: number;
}

// 조건이 지금 모두 맞는 Pod입니다(결정 12). since는 모든 조건이 맞기 시작한 시각(가장 늦게 맞은 조건),
// readyAt은 모든 조건의 지속 시간을 채우는 시각입니다. 지나면 발동할 수 있습니다.
export interface RuleMatch {
  pod: PodRef;
  since: number;
  readyAt: number;
}

// 규칙의 지금 상태입니다(결정 13, 18).
export interface RuleState {
  // 조건이 지금 모두 맞는 Pod입니다. readyAt 순서입니다.
  matching: RuleMatch[];
  // 마지막으로 발동한 시각(알림만·실행·건너뜀)입니다.
  lastFiredAt?: number;
  // 쉬는 중이면 끝나는 시각입니다.
  coolingUntil?: number;
  // 최근 1시간에 발동한(알림만과 실행) 횟수입니다. maxPerHour와 견줍니다.
  firedLastHour: number;
  // 자동 조치를 실행하는 중입니다.
  running?: true;
}

// 규칙이 발동하지 못하거나 화면이 미리 알릴 것입니다(결정 19).
// namespace-not-watched: GLASSPOD_NAMESPACES에 없음, actions-disabled: 자동인데 GLASSPOD_ACTION_NAMESPACES에 없음,
// deployment-not-found: 쿠버네티스에 그 Deployment가 없음, hpa: 스케일 규칙인데 HPA가 붙어 있음(자동 스케일은 건너뜀)
export type RuleNote =
  "namespace-not-watched" | "actions-disabled" | "deployment-not-found" | "hpa";

export interface RuleItem extends RuleDefinition {
  state: RuleState;
  notes: RuleNote[];
}

// 규칙 파일 상태입니다(결정 1, 9).
export interface RulesFileState {
  // GLASSPOD_RULES_FILE입니다. 없으면 규칙이 꺼져 있습니다.
  path?: string;
  // 지금 규칙을 받아들인 시각입니다. 한 번도 받아들이지 못했으면 없습니다(규칙 없음).
  loadedAt?: number;
  // 마지막으로 읽은 파일이 틀렸거나 읽지 못했을 때입니다. 그때도 지금 규칙(loadedAt의 것)을 그대로 씁니다.
  error?: { at: number; detail: string };
}

export interface RulesView {
  file: RulesFileState;
  rules: RuleItem[];
}

// 발동의 결과입니다(결정 17). notified: 알림만(실행했을 것), executed: 자동으로 실행함(결과는 actionResult), skipped: 건너뜀
export type RuleOutcome = "notified" | "executed" | "skipped";

// 건너뛴 이유입니다(결정 3, 13~15).
export type RuleSkipReason =
  | "max-per-hour"
  | "no-deployment"
  | "isolated-limit"
  | "too-few-healthy"
  | "hpa"
  | "at-limit";

// 발동할 때 맞은 조건과 그때 값입니다. 조건은 그때 규칙의 것을 그대로 담습니다.
export interface RuleConditionMatch {
  condition: RuleCondition;
  // 이 조건이 맞기 시작한 시각입니다.
  since: number;
  // status: 그때 판단, outlier: 이 Pod 값과 다른 Pod 중앙값, metric: 그때 값(counter·event:error는 분당)입니다.
  status?: PodStatus;
  value?: number;
  peerMedian?: number;
}

// 규칙 기록 한 건입니다(결정 17). 서버 저장소도 이 모양 그대로 남깁니다.
export interface RuleFiring {
  // 서버가 만든 UUID입니다.
  id: string;
  rule: string;
  mode: "notify" | "auto";
  // 발동한 시각입니다. 자동 실행은 조치가 끝난 뒤 남지만 시각은 발동한 때입니다.
  at: number;
  // 하는(했을) 조치와 대상입니다. 대상 uid는 그때 ClusterState의 uid입니다.
  action: "restart-pod" | "isolate-pod" | "scale-deployment";
  target: ActionTarget;
  // 조건이 맞은 Pod입니다. 스케일도 이 Pod 때문에 발동합니다.
  pod: PodRef;
  deployment: string;
  conditions: RuleConditionMatch[];
  outcome: RuleOutcome;
  skipReason?: RuleSkipReason;
  // too-few-healthy: 대상을 뺀 건강한 Pod 수와 필요한 수입니다.
  healthy?: number;
  needed?: number;
  // 스케일: 그때 원하는 replica 수와 바꿀(바꿨을) 수입니다.
  scale?: { from: number; to: number };
  // executed: 조치 기록(ActionItem)의 id와 결과입니다.
  actionId?: string;
  actionResult?: ActionResult;
  actionError?: ActionErrorCode;
}

// GET /api/rules 본문입니다. firings는 서버가 남긴 규칙 기록 전부(최근 1,000건), 발동한 순서입니다.
export interface RulesBody extends RulesView {
  serverTime: number;
  firings: RuleFiring[];
}
