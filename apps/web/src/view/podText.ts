// 판단을 화면 글로 바꾸는 순수 함수입니다(docs/guides/T18.md '판단 문장', 결정 11, 13, 14).
// 서버의 reason은 코드(no-metrics, OOMKilled 등)이므로 화면 문장은 여기서 만듭니다. 목록은 명사형, 타임라인은 '~습니다'입니다.
import type {
  PodItem,
  PodOutlier,
  PodRestart,
  PodSeverity,
  PodStatus,
  PodStatusChange,
} from "@glasspod/protocol";

// 판단 이름입니다(design.md 7.5).
export const STATUS_LABEL: Record<PodStatus, string> = {
  terminated: "종료됨",
  "pod-failing": "Pod 이상",
  stalled: "앱 멈춤 의심",
  disconnected: "연결 끊김",
  restarted: "재시작",
  "not-ready": "준비 안 됨",
  starting: "시작 중",
  "no-sdk": "SDK 없음",
  ok: "정상",
};

// 판단 표의 순서입니다(위가 먼저). 같은 강조 안에서 정렬할 때 씁니다.
export const STATUS_ORDER: readonly PodStatus[] = [
  "terminated",
  "pod-failing",
  "stalled",
  "disconnected",
  "restarted",
  "not-ready",
  "starting",
  "no-sdk",
  "ok",
];

// 화면의 강조 색입니다(design.md 12장 '상태 배지와 강조 색'). 강조 없음 가운데 정상만 따로 칠합니다.
export type Tone = "critical" | "warning" | "ok" | "neutral";

// 판단마다 정해진 강조입니다. 타임라인의 이전 판단처럼 severity가 함께 오지 않는 값에도 씁니다.
const STATUS_TONE: Record<PodStatus, Tone> = {
  terminated: "neutral",
  "pod-failing": "critical",
  stalled: "critical",
  disconnected: "critical",
  restarted: "warning",
  "not-ready": "warning",
  starting: "neutral",
  "no-sdk": "neutral",
  ok: "ok",
};

export function statusTone(status: PodStatus): Tone {
  return STATUS_TONE[status];
}

export function severityRank(severity: PodSeverity): number {
  return severity === "critical" ? 0 : severity === "warning" ? 1 : 2;
}

// 걸린 시간을 'N초', 'N분', 'N시간 M분', 'N일 M시간'으로 씁니다. 음수는 0초로 봅니다.
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) {
    return `${seconds}초`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}분`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest === 0 ? `${hours}시간` : `${hours}시간 ${rest}분`;
  }
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest === 0 ? `${days}일` : `${days}일 ${rest}시간`;
}

// 항목 오른쪽 위의 시간입니다. 재시작은 재시작한 때부터, 위험·주의는 판단이 시작된 때부터, 그 밖은 이어진 시간입니다.
export function timeLabel(item: PodItem, now: number): string {
  if (item.status === "restarted" && item.restart !== undefined) {
    return `${formatDuration(now - item.restart.at)} 전`;
  }
  if (item.severity !== "none") {
    return `${formatDuration(now - item.since)} 전부터`;
  }
  return `${formatDuration(now - item.since)}째`;
}

// 브라우저 시간대의 'HH:MM:SS'입니다. 타임라인의 시각에 씁니다.
export function formatClock(epochMs: number): string {
  const date = new Date(epochMs);
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

const integerFormat = new Intl.NumberFormat("ko-KR", {
  maximumFractionDigits: 0,
});

const BYTES_PER_MB = 1024 * 1024;

// 밀리초 지표입니다. 10ms보다 작으면 소수 한 자리, 그 밖은 정수에 천 단위 쉼표입니다. 없으면 '—'.
export function formatMs(value: number | undefined): string {
  if (value === undefined) {
    return "—";
  }
  if (value < 10) {
    return `${value.toFixed(1)} ms`;
  }
  return `${integerFormat.format(Math.round(value))} ms`;
}

// 바이트를 MB(1024² 바이트) 정수로 씁니다. 없으면 '—'.
export function formatMegabytes(bytes: number | undefined): string {
  if (bytes === undefined) {
    return "—";
  }
  return `${integerFormat.format(Math.round(bytes / BYTES_PER_MB))} MB`;
}

// 분당 밀리초(GC에 쓴 시간)입니다. 없으면 '—'.
export function formatMsPerMinute(value: number | undefined): string {
  return value === undefined ? "—" : `${formatMs(value)}/분`;
}

// ── 런타임에 따라 다른 것(docs/guides/T40.md) ──

// SDK가 hello에 알린 언어로 가릅니다(예: java@0.0.0). 지표가 있는지로 가르지 않습니다.
// 멈춘 Pod는 값이 오래돼 목록 지표에서 빠지기 때문입니다.
export function isJava(item: PodItem | undefined): boolean {
  return item?.sdk?.sdk.startsWith("java@") === true;
}

// 목록과 격리된 Pod 화면의 첫 지표 칸입니다. 런타임이 앱을 멈추게 한 정도를 보입니다.
export interface RuntimeCell {
  label: string;
  value: string;
  // 마우스를 올리면 보이는 설명입니다.
  title?: string;
  // 지표 비교(T34)가 이 칸을 칠할 때의 지표 이름입니다. GC 시간은 비교하지 않아 없습니다.
  outlierMetric?: string;
}

// Node는 이벤트 루프 지연 p99, 이벤트 루프가 없는 Java는 GC에 쓴 시간입니다.
export function runtimeCell(item: PodItem): RuntimeCell {
  return isJava(item)
    ? {
        label: "GC",
        value: formatMsPerMinute(item.metrics.gcTimeMsPerMinute),
        title: "최근 1분 동안 GC에 쓴 시간",
      }
    : {
        label: "루프 p99",
        value: formatMs(item.metrics.eventLoopP99Ms),
        outlierMetric: OUTLIER_METRIC.eventLoopP99Ms,
      };
}

// ── 지표 비교(docs/guides/T34.md 결정 11, 15~17) ──

// 비교한 값의 이름입니다. 서버(apps/server/src/outliers.ts)와 같은 문자열입니다(웹은 protocol에서 타입만 가져옴).
export const OUTLIER_METRIC = {
  eventLoopP99Ms: "runtime.event_loop.lag_p99_ms",
  heapUsedBytes: "runtime.heap.used_bytes",
  httpP99Ms: "http.requests.duration_p99_ms",
  http5xx: "http.requests.errors_total",
  errorEvents: "event:error",
  inFlight: "http.requests.in_flight",
} as const;

const OUTLIER_LABEL: Record<string, string> = {
  [OUTLIER_METRIC.eventLoopP99Ms]: "루프 p99",
  [OUTLIER_METRIC.heapUsedBytes]: "힙",
  [OUTLIER_METRIC.httpP99Ms]: "요청 p99",
  [OUTLIER_METRIC.http5xx]: "5xx",
  [OUTLIER_METRIC.errorEvents]: "예외",
  [OUTLIER_METRIC.inFlight]: "처리 중 요청",
};

// 값 이름입니다. 앱이 등록한 gauge(app.*)는 지표 이름 그대로입니다.
export function outlierLabel(metric: string): string {
  return OUTLIER_LABEL[metric] ?? metric;
}

const decimalFormat = new Intl.NumberFormat("ko-KR", {
  maximumFractionDigits: 1,
});

// 목록 지표 칸과 같은 형식입니다. 5xx와 예외는 분당 개수, app.* gauge는 소수 한 자리까지입니다.
// 처리 중 요청은 '건'이고, 중앙값이 0.5건일 수 있어 소수 한 자리까지 씁니다.
export function formatOutlierValue(metric: string, value: number): string {
  switch (metric) {
    case OUTLIER_METRIC.eventLoopP99Ms:
    case OUTLIER_METRIC.httpP99Ms:
      return formatMs(value);
    case OUTLIER_METRIC.heapUsedBytes:
      return formatMegabytes(value);
    case OUTLIER_METRIC.http5xx:
    case OUTLIER_METRIC.errorEvents:
      return `${integerFormat.format(Math.round(value))}/분`;
    case OUTLIER_METRIC.inFlight:
      return `${decimalFormat.format(value)}건`;
    default:
      return decimalFormat.format(value);
  }
}

// '요청 p99 1,003 ms (다른 Pod 31 ms)'입니다. 상세는 '다른 Pod 중앙값'으로 씁니다.
export function outlierPhrase(
  outlier: PodOutlier,
  peerWord = "다른 Pod",
): string {
  return `${outlierLabel(outlier.metric)} ${formatOutlierValue(outlier.metric, outlier.value)} (${peerWord} ${formatOutlierValue(outlier.metric, outlier.peerMedian)})`;
}

// 목록 항목의 한 줄입니다. 높은 값이 없으면 undefined입니다.
export function outlierLine(
  outliers: readonly PodOutlier[] | undefined,
): string | undefined {
  if (outliers === undefined || outliers.length === 0) {
    return undefined;
  }
  return ["다른 Pod보다 높음", ...outliers.map((o) => outlierPhrase(o))].join(
    " · ",
  );
}

// 상세 머리줄의 문장입니다. 가장 먼저 높아진 때부터의 시간을 붙입니다. 높은 값이 없으면 undefined입니다.
export function outlierSentence(
  outliers: readonly PodOutlier[] | undefined,
  now: number,
): string | undefined {
  if (outliers === undefined || outliers.length === 0) {
    return undefined;
  }
  const peers = Math.max(...outliers.map((outlier) => outlier.peers));
  const since = Math.min(...outliers.map((outlier) => outlier.since));
  const phrases = outliers
    .map((outlier) => outlierPhrase(outlier, "다른 Pod 중앙값"))
    .join(", ");
  return `같은 Deployment의 다른 Pod ${peers}개보다 높습니다: ${phrases} · ${formatDuration(now - since)}째`;
}

function restartPhrase(restart: PodRestart | undefined): string {
  if (restart?.reason === undefined) {
    return "새 instance로 다시 붙음";
  }
  return restart.exitCode === undefined
    ? `${restart.reason}로 재시작`
    : `${restart.reason} (${restart.exitCode})로 재시작`;
}

function terminatedPhrase(reason: string | undefined): string {
  switch (reason) {
    case "terminating":
      return "Pod를 끝내는 중";
    case "deleted":
      return "쿠버네티스에서 지워짐";
    case "Succeeded":
      return "Pod가 끝남 (Succeeded)";
    default:
      return "Pod가 종료됨";
  }
}

// 목록 항목의 판단 문장(명사형)입니다. now는 서버 시계입니다.
export function podSentence(item: PodItem, now: number): string {
  const base = ((): string => {
    switch (item.status) {
      case "terminated":
        return terminatedPhrase(item.reason);
      case "pod-failing":
        return item.reason === "Failed"
          ? "Pod 실패 (Failed)"
          : `컨테이너를 띄우지 못함 (${item.reason ?? "이유 없음"})`;
      case "stalled": {
        const from = item.sdk?.lastMetricsAt ?? item.sdk?.connectedAt;
        // Java SDK는 앱과 다른 스레드라 metrics가 끊기면 대개 JVM 전체가 멈춘 것입니다(T40).
        const suspect = isJava(item)
          ? "JVM 멈춤 의심"
          : "이벤트 루프 막힘 의심";
        return from === undefined
          ? `metrics 없음 · ${suspect}`
          : `metrics ${formatDuration(now - from)}째 없음 · ${suspect}`;
      }
      case "disconnected": {
        const at = item.sdk?.disconnectedAt;
        return at === undefined
          ? "SDK 연결 끊김"
          : `SDK 연결이 ${formatDuration(now - at)} 전에 끊김`;
      }
      case "restarted":
        return restartPhrase(item.restart);
      case "not-ready":
        return "SDK는 정상 · 쿠버네티스 Ready 아님";
      case "starting":
        return item.reason === undefined
          ? "시작 중"
          : `시작 중 (${item.reason})`;
      case "no-sdk":
        return "쿠버네티스 정보만 봄";
      case "ok":
        // 판단은 정상이어도 다른 Pod보다 높은 값이 있으면 '이상 신호 없음'이라 쓰지 않습니다(docs/guides/T34.md).
        return (item.outliers?.length ?? 0) > 0
          ? "연결과 쿠버네티스 상태는 정상"
          : "이상 신호 없음";
    }
  })();
  // 우선순위가 높은 판단에 가려진 30분 안의 재시작도 알립니다(docs/guides/T13.md 결정 8).
  if (item.status !== "restarted" && item.restart !== undefined) {
    return `${base} · ${formatDuration(now - item.restart.at)} 전 재시작`;
  }
  return base;
}

// 타임라인 한 줄의 문장('~습니다')입니다. 판단 변화 기록에는 재시작의 종료 코드가 없으므로 이유만 씁니다.
// 판단 변화 목록에서 새 Pod가 처음 정상이 된 변화를 고릅니다(docs/guides/T27.md). 시작 중을 본 뒤 정상인 적이 없던 Pod가
// 정상이 된 것이라, 앞 판단이 준비 안 됨(readiness 대기)이어도 '다시'가 아닙니다. 목록의 순서는 상관없습니다.
export function firstOkChanges(
  changes: readonly PodStatusChange[],
): Set<PodStatusChange> {
  const first = new Set<PodStatusChange>();
  // Pod마다 시작 중을 본 뒤 아직 정상이 된 적이 없는지입니다.
  const fresh = new Map<string, boolean>();
  for (const change of [...changes].sort((a, b) => a.at - b.at)) {
    const key = `${change.pod.namespace}/${change.pod.name}`;
    if (change.status === "starting") {
      fresh.set(key, true);
    } else if (change.status === "ok") {
      if (fresh.get(key) === true) {
        first.add(change);
      }
      fresh.set(key, false);
    } else if (change.previous === "ok") {
      fresh.set(key, false);
    }
  }
  return first;
}

// firstOk는 firstOkChanges가 고른 변화인지입니다.
export function changeSentence(
  change: PodStatusChange,
  firstOk = false,
): string {
  switch (change.status) {
    case "terminated":
      switch (change.reason) {
        case "terminating":
          return "Pod를 끝내는 중입니다.";
        case "deleted":
          return "쿠버네티스에서 지워졌습니다.";
        case "Succeeded":
          return "Pod가 끝났습니다 (Succeeded).";
        default:
          return "Pod가 종료됐습니다.";
      }
    case "pod-failing":
      return change.reason === "Failed"
        ? "Pod가 실패했습니다 (Failed)."
        : `쿠버네티스가 컨테이너를 띄우지 못합니다 (${change.reason ?? "이유 없음"}).`;
    case "stalled":
      return "metrics가 3주기 동안 오지 않았습니다.";
    case "disconnected":
      return "SDK 연결이 끊겼습니다.";
    case "restarted":
      return change.reason === undefined
        ? "새 instance로 다시 붙었습니다."
        : `Pod가 재시작했습니다. 쿠버네티스 종료 이유 ${change.reason}.`;
    case "not-ready":
      return "쿠버네티스가 Pod를 Ready로 보지 않습니다.";
    case "starting":
      return change.reason === undefined
        ? "Pod를 시작하는 중입니다."
        : `Pod를 시작하는 중입니다 (${change.reason}).`;
    case "no-sdk":
      return "SDK가 붙지 않은 Pod입니다.";
    case "ok":
      // 새 Pod가 처음 정상이 된 것(시작 중, SDK가 아직 붙지 않음, T26. 시작 중 → 준비 안 됨 → 정상, T27)은 '다시'가 아닙니다.
      return firstOk ||
        change.previous === undefined ||
        change.previous === "starting" ||
        change.previous === "no-sdk"
        ? "이상 신호가 없습니다."
        : "다시 정상입니다.";
  }
}
