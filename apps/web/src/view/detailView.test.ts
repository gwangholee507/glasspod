import type {
  MetricSeriesBody,
  PodDetailBody,
  PodEvent,
  PodItem,
  PodMetricValue,
} from "@glasspod/protocol";
import { describe, expect, it } from "vitest";
import {
  chartSeries,
  chooseFourthChart,
  currentValue,
  fixedCharts,
  formatDisplayValue,
  fourthChartOptions,
  isolatedIndexes,
  metricUnit,
  nearestValueIndex,
  podFacts,
  refreshDelayMs,
  restartChartMetric,
  restartMarks,
  shortInstance,
  whatHappened,
} from "./detailView.js";

const POD = { namespace: "shop", name: "orders-1" };
const OLD = "3f9c0000-0000-0000-0000-000000000a21";
const NEW = "7b1d0000-0000-0000-0000-000000000c44";

function item(fields: Partial<PodItem> = {}): PodItem {
  return {
    pod: POD,
    deployment: "orders",
    status: "restarted",
    severity: "warning",
    since: 50_000,
    restart: {
      at: 40_000,
      reason: "OOMKilled",
      exitCode: 137,
      previousInstanceId: OLD,
    },
    kube: {
      uid: "u",
      phase: "Running",
      ready: true,
      terminating: false,
      restarts: 1,
      ip: "10.1.0.47",
      createdAt: "1970-01-01T00:00:00Z",
    },
    sdk: {
      connected: true,
      instanceId: NEW,
      sdk: "node@0.1.0",
      instanceSince: 45_000,
      connectedAt: 45_000,
      missed: 0,
    },
    metrics: {},
    ...fields,
  };
}

function event(fields: Partial<PodEvent>): PodEvent {
  return {
    instanceId: OLD,
    seq: 1,
    ts: 30_000,
    receivedAt: 30_000,
    level: "error",
    name: "exception",
    count: 1,
    ...fields,
  };
}

function detail(fields: Partial<PodDetailBody> = {}): PodDetailBody {
  return {
    serverTime: 60_000,
    item: item(),
    values: [],
    events: [],
    restartCauses: [],
    connections: [],
    statusChanges: [],
    kubeEvents: [],
    actions: [],
    ruleFirings: [],
    ...fields,
  };
}

describe("refreshDelayMs", () => {
  it("waits until five seconds passed since the last start", () => {
    expect(refreshDelayMs(undefined, 1_000)).toBe(0);
    expect(refreshDelayMs(1_000, 2_000)).toBe(4_000);
    expect(refreshDelayMs(1_000, 6_000)).toBe(0);
    expect(refreshDelayMs(1_000, 9_000)).toBe(0);
  });
});

describe("shortInstance", () => {
  it("keeps the head and tail of long ids", () => {
    expect(shortInstance(OLD)).toBe("3f9c…a21");
    expect(shortInstance("abc")).toBe("abc");
  });
});

describe("whatHappened", () => {
  it("puts rule firings on top at the same time", () => {
    const { rows } = whatHappened(
      detail({
        ruleFirings: [
          {
            id: "f1",
            rule: "stalled-restart",
            mode: "notify",
            at: 40_000,
            action: "restart-pod",
            target: { kind: "pod", namespace: "shop", name: "a", uid: "u" },
            pod: { namespace: "shop", name: "a" },
            deployment: "orders",
            conditions: [
              {
                condition: {
                  signal: "status",
                  statuses: ["stalled"],
                  forMs: 30_000,
                },
                since: 10_000,
                status: "stalled",
              },
            ],
            outcome: "notified",
          },
        ],
      }),
      item(),
    );
    expect(rows[0]).toEqual({
      key: "rule/f1",
      at: 40_000,
      kind: "rule",
      tone: "neutral",
      label: "규칙",
      title: "stalled-restart · 알림만 · 실행했을 것",
      detail:
        "알림만이라 실행하지 않았습니다. 자동이었으면 재시작했을 것입니다. 조건: 판단 앱 멈춤 의심",
    });
  });

  it("merges every kind of row, latest first, and numbers restart causes", () => {
    const timeout = event({
      seq: 7,
      ts: 39_000,
      message: "fake DB timed out after 1000ms",
      count: 7,
      data: { route: "POST /orders", errorType: "TimeoutError" },
    });
    const retry = event({
      seq: 5,
      ts: 35_000,
      level: "warn",
      name: "app.orders.retry",
      message: "DB 재시도",
      count: 24,
    });
    const body = detail({
      events: [
        retry,
        timeout,
        event({
          instanceId: NEW,
          seq: 1,
          ts: 47_000,
          level: "info",
          name: "state",
          message: "app.mode: ready",
          data: { name: "app.mode", to: "ready" },
        }),
      ],
      restartCauses: [timeout, retry],
      connections: [
        { instanceId: OLD, change: "disconnected", at: 40_500, code: 1006 },
        { instanceId: NEW, change: "connected", at: 45_000, newInstance: true },
      ],
      statusChanges: [
        {
          pod: POD,
          at: 46_000,
          status: "restarted",
          severity: "warning",
          reason: "OOMKilled",
          previous: "disconnected",
        },
      ],
      kubeEvents: [
        {
          uid: "k1",
          type: "Warning",
          reason: "BackOff",
          message: "Back-off restarting failed container",
          count: 2,
          lastAt: 42_000,
        },
      ],
    });
    const { rows, truncated } = whatHappened(body, item());
    expect(truncated).toBe(false);
    expect(rows.map((row) => [row.at, row.kind, row.label, row.title])).toEqual(
      [
        [47_000, "event", "info", "app.mode: ready"],
        [
          46_000,
          "status",
          "판단",
          "Pod가 재시작했습니다. 쿠버네티스 종료 이유 OOMKilled.",
        ],
        [45_000, "connection", "SDK", "새 instance로 연결됨"],
        [42_000, "kube", "쿠버네티스", "BackOff"],
        [40_500, "connection", "SDK", "연결 끊김"],
        [
          40_000,
          "restart",
          "쿠버네티스",
          "OOMKilled (exit 137) → 컨테이너 재시작",
        ],
        [
          39_000,
          "event",
          "error",
          "TimeoutError: fake DB timed out after 1000ms",
        ],
        [35_000, "event", "warn", "app.orders.retry"],
      ],
    );
    const byTitle = new Map(rows.map((row) => [row.title, row]));
    expect(byTitle.get("OOMKilled (exit 137) → 컨테이너 재시작")).toMatchObject(
      {
        tone: "critical",
        detail: "새 instance 7b1d…c44로 다시 붙음",
      },
    );
    expect(
      byTitle.get("TimeoutError: fake DB timed out after 1000ms"),
    ).toMatchObject({
      tone: "critical",
      cause: 1,
      detail: "POST /orders · 7번 · 이전 instance 3f9c…a21",
    });
    expect(byTitle.get("app.orders.retry")).toMatchObject({
      tone: "warning",
      cause: 2,
      detail: "DB 재시도 · 24번 · 이전 instance 3f9c…a21",
    });
    expect(byTitle.get("BackOff")).toMatchObject({
      tone: "warning",
      detail: "Back-off restarting failed container · 2번",
    });
    expect(byTitle.get("app.mode: ready")).not.toHaveProperty("detail");
    expect(rows.find((row) => row.kind === "status")?.status).toEqual({
      previous: "disconnected",
      next: "restarted",
    });
  });

  it("points an OOMKilled restart to the RSS graph", () => {
    const warn = event({ seq: 2, level: "warn", name: "app.memory.high" });
    const body = detail({
      events: [warn],
      restartCauses: [warn],
      values: [
        {
          name: "runtime.memory.limit_bytes",
          kind: "gauge",
          value: 256 * 1024 * 1024,
          ts: 47_000,
          receivedAt: 47_000,
        },
      ],
    });
    const { rows } = whatHappened(body, item());
    const byTitle = new Map(rows.map((row) => [row.title, row]));
    expect(byTitle.get("app.memory.high")?.cause).toBe(1);
    expect(byTitle.get("OOMKilled (exit 137) → 컨테이너 재시작")).toMatchObject(
      {
        detail: "새 instance 7b1d…c44로 다시 붙음",
        note: "OOMKilled는 SIGKILL이라 앱은 죽는 순간의 event를 보내지 못합니다. 지표의 runtime.memory.rss_bytes(RSS) 그래프를 컨테이너 메모리 한도 256 MB와 견줘 보세요.",
      },
    );
  });

  it("writes the OOM note without a limit, and none for a pod without SDK", () => {
    const note = (fields: Partial<PodItem>) =>
      whatHappened(detail(), item(fields)).rows.find(
        (row) => row.kind === "restart",
      )?.note;
    // 원인 후보가 비어 있어도 OOMKilled는 이 안내만 씁니다(T41 결정 6).
    expect(note({})).toBe(
      "OOMKilled는 SIGKILL이라 앱은 죽는 순간의 event를 보내지 못합니다. 지표의 runtime.memory.rss_bytes(RSS) 그래프를 컨테이너 메모리 한도와 견줘 보세요.",
    );
    const noSdk = item();
    delete noSdk.sdk;
    expect(whatHappened(detail(), noSdk).rows[0]).not.toHaveProperty("note");
  });

  // 종료 이유가 OOMKilled가 아닌 재시작입니다(T41).
  const failed = (exitCode: number, fields: Partial<PodItem> = {}) =>
    item({
      restart: {
        at: 40_000,
        reason: "Error",
        exitCode,
        previousInstanceId: OLD,
      },
      ...fields,
    });
  const restartNoteOf = (body: PodDetailBody, target: PodItem) =>
    whatHappened(body, target).rows.find((row) => row.kind === "restart")?.note;
  const NO_CAUSE =
    "직전 instance에서 받은 error·warn event가 없습니다. 죽기 전 출력은 kubectl -n shop logs orders-1 --previous로 확인하세요.";

  it("says where to look when a restart has no cause", () => {
    const ready = event({ level: "info", name: "state" });
    const body = detail({ events: [ready] });
    expect(restartNoteOf(body, failed(1))).toBe(NO_CAUSE);
    const { rows } = whatHappened(body, failed(1));
    expect(rows.find((row) => row.kind === "event")).not.toHaveProperty(
      "cause",
    );
    // 종료 코드가 137이어도 이유가 OOMKilled가 아니면 같은 안내이고 RSS 그래프를 가리키지 않습니다.
    expect(restartNoteOf(body, failed(137))).toBe(NO_CAUSE);
    expect(restartChartMetric(failed(137))).toBeUndefined();
  });

  it("explains exit code 143 and then says where to look", () => {
    const { rows } = whatHappened(detail(), failed(143));
    expect(rows.find((row) => row.kind === "restart")).toMatchObject({
      title: "Error (exit 143) → 컨테이너 재시작",
      note: `종료 코드 143은 보통 종료 신호(SIGTERM)를 받고 끝났다는 뜻입니다. ${NO_CAUSE}`,
    });
  });

  it("numbers the causes and adds no note when there are any", () => {
    const crash = event({});
    const body = detail({ events: [crash], restartCauses: [crash] });
    const { rows } = whatHappened(body, failed(1));
    expect(rows.find((row) => row.kind === "event")?.cause).toBe(1);
    expect(restartNoteOf(body, failed(1))).toBeUndefined();
  });

  it("does not claim there was no cause without knowing the previous instance", () => {
    const unknown = item({
      restart: { at: 40_000, reason: "Error", exitCode: 1 },
    });
    expect(restartNoteOf(detail(), unknown)).toBeUndefined();
    // SDK가 연결되어 있지 않은 동안은 안내를 붙이지 않습니다(T41 결정 4, T44 결정 3).
    const waiting = failed(1, {
      sdk: {
        connected: false,
        instanceId: NEW,
        sdk: "node@0.1.0",
        instanceSince: 30_000,
        connectedAt: 30_000,
        missed: 0,
      },
    });
    expect(restartNoteOf(detail(), waiting)).toBeUndefined();
  });

  it("does not name the dead instance as the new one while waiting for it", () => {
    // 새 instance가 붙기 전에는 item.sdk가 방금 죽은 instance입니다(T44).
    const dead = {
      connected: false,
      instanceId: OLD,
      sdk: "node@0.1.0",
      instanceSince: 30_000,
      connectedAt: 30_000,
      missed: 0,
    };
    const waiting = failed(1, {
      restart: {
        at: 40_000,
        reason: "Error",
        exitCode: 1,
        previousInstanceId: OLD,
        awaitingInstance: true,
      },
      sdk: dead,
    });
    const crash = event({});
    const body = detail({ events: [crash], restartCauses: [crash] });
    const rows = whatHappened(body, waiting).rows;
    expect(rows.find((row) => row.kind === "restart")).not.toHaveProperty(
      "detail",
    );
    // 후보는 죽은 instance의 것으로 번호가 붙습니다.
    expect(rows.find((row) => row.kind === "event")?.cause).toBe(1);
    // 새 instance가 붙으면 줄이 생깁니다.
    const attached = failed(1);
    expect(
      whatHappened(body, attached).rows.find((row) => row.kind === "restart"),
    ).toMatchObject({ detail: "새 instance 7b1d…c44로 다시 붙음" });
  });

  it("skips the restart row without a kubernetes reason and caps rows", () => {
    const body = detail({
      events: Array.from({ length: 5 }, (_, index) =>
        event({ instanceId: NEW, seq: index, ts: index }),
      ),
    });
    const { rows, truncated } = whatHappened(
      body,
      item({ restart: { at: 1, previousInstanceId: OLD } }),
      3,
    );
    expect(rows.map((row) => row.at)).toEqual([4, 3, 2]);
    expect(truncated).toBe(true);
  });

  it("names the unhandled crash by origin and treats a new pod's first ok as first", () => {
    const body = detail({
      events: [
        event({
          seq: 1,
          message: "demo crash: uncaught exception",
          data: {
            errorType: "DemoCrashError",
            origin: "uncaughtException",
            fatal: true,
          },
        }),
        event({
          seq: 2,
          message: "demo crash: unhandled rejection",
          data: {
            errorType: "DemoCrashError",
            origin: "unhandledRejection",
            fatal: true,
          },
        }),
      ],
      statusChanges: [
        { pod: POD, at: 1_000, status: "starting", severity: "none" },
        {
          pod: POD,
          at: 2_000,
          status: "not-ready",
          severity: "warning",
          previous: "starting",
        },
        {
          pod: POD,
          at: 3_000,
          status: "ok",
          severity: "none",
          previous: "not-ready",
        },
      ],
    });
    const byTitle = new Map(
      whatHappened(body, item()).rows.map((row) => [row.title, row]),
    );
    expect(
      byTitle.get("DemoCrashError: demo crash: uncaught exception")?.detail,
    ).toBe("처리되지 않은 예외 · 이전 instance 3f9c…a21");
    expect(
      byTitle.get("DemoCrashError: demo crash: unhandled rejection")?.detail,
    ).toBe("처리되지 않은 Promise 거부 · 이전 instance 3f9c…a21");
    expect(byTitle.has("이상 신호가 없습니다.")).toBe(true);
    expect(byTitle.has("다시 정상입니다.")).toBe(false);
  });

  it("adds a row for each action on this pod", () => {
    const body = detail({
      actions: [
        {
          id: "a1",
          action: "restart-pod",
          target: {
            kind: "pod",
            namespace: "shop",
            name: "orders-1",
            uid: "u",
          },
          actor: { kind: "user" },
          requestedAt: 50_000,
          finishedAt: 50_100,
          result: "failed",
          error: "target-changed",
          kubeStatus: 409,
        },
      ],
    });
    const [row] = whatHappened(body, item()).rows;
    expect(row).toEqual({
      key: "action/a1",
      at: 50_000,
      kind: "action",
      tone: "warning",
      label: "조치",
      title: "Pod 재시작 · 개발자",
      detail:
        "HTTP 409 · 같은 이름의 다른 Pod로 바뀌었습니다. 목록을 다시 보고 실행합니다.",
    });
  });
});

describe("chooseFourthChart", () => {
  function value(name: string, kind: PodMetricValue["kind"] = "gauge") {
    return { name, kind, value: 1, ts: 1, receivedAt: 1 };
  }
  const values = [
    value("runtime.heap.used_bytes"),
    value("runtime.heap.limit_bytes"),
    value("http.requests.errors_total", "counter"),
    value("app.orders.processed", "counter"),
    value("app.queue.length"),
    value("runtime.rss_bytes"),
  ];

  it("picks the first app gauge by default and keeps a valid choice", () => {
    expect(chooseFourthChart(values, undefined)).toEqual({
      name: "app.queue.length",
      title: "app.queue.length",
      unit: "number",
    });
    expect(chooseFourthChart(values, "app.orders.processed")).toEqual({
      name: "app.orders.processed",
      title: "app.orders.processed",
      unit: "perMinute",
    });
    // 고정 그래프와 힙 한도는 고를 수 없습니다.
    expect(chooseFourthChart(values, "runtime.heap.used_bytes")?.name).toBe(
      "app.queue.length",
    );
  });

  it("prefers a metric that is higher than the other pods", () => {
    // 다른 Pod보다 높은 값 가운데 고를 수 있는 것(그래프가 있는 것)을 순서대로 봅니다(docs/guides/T34.md 결정 16).
    expect(
      chooseFourthChart(values, undefined, [
        "http.requests.duration_p99_ms",
        "event:error",
        "http.requests.errors_total",
      ])?.name,
    ).toBe("http.requests.errors_total");
    // 개발자가 고른 것이 먼저입니다.
    expect(
      chooseFourthChart(values, "runtime.rss_bytes", [
        "http.requests.errors_total",
      ])?.name,
    ).toBe("runtime.rss_bytes");
    // 고를 수 있는 것이 없으면 원래 기본값입니다.
    expect(chooseFourthChart(values, undefined, ["event:error"])?.name).toBe(
      "app.queue.length",
    );
    // 높은 값에 app.* gauge가 있으면 서버가 보낸 순서와 상관없이 먼저입니다(docs/guides/T26.md).
    expect(
      chooseFourthChart(values, undefined, [
        "http.requests.errors_total",
        "event:error",
        "app.queue.length",
      ])?.name,
    ).toBe("app.queue.length");
  });

  it("falls back to 5xx, then the first metric, then nothing", () => {
    const noApp = values.filter((entry) => !entry.name.startsWith("app."));
    expect(chooseFourthChart(noApp, undefined)).toEqual({
      name: "http.requests.errors_total",
      title: "5xx",
      unit: "perMinute",
    });
    expect(
      chooseFourthChart([value("runtime.rss_bytes")], undefined)?.unit,
    ).toBe("megabytes");
    expect(
      chooseFourthChart([value("runtime.heap.used_bytes")], undefined),
    ).toBe(undefined);
  });

  it("puts the restart's metric before outliers but after the chosen one", () => {
    const values = [
      value("app.queue.length"),
      value("runtime.memory.rss_bytes"),
    ];
    const lead = restartChartMetric(item());
    expect(
      chooseFourthChart(values, undefined, ["app.queue.length"], lead),
    ).toMatchObject({ name: "runtime.memory.rss_bytes", unit: "megabytes" });
    expect(chooseFourthChart(values, "app.queue.length", [], lead)?.name).toBe(
      "app.queue.length",
    );
    // 고른 지표가 이 Pod에 없으면 RSS입니다.
    expect(chooseFourthChart(values, "app.missing", [], lead)?.name).toBe(
      "runtime.memory.rss_bytes",
    );
  });
});

describe("fixedCharts", () => {
  const java = item({
    sdk: {
      connected: true,
      instanceId: NEW,
      sdk: "java@0.0.0",
      instanceSince: 45_000,
      connectedAt: 45_000,
      missed: 0,
    },
  });
  const names = (target: PodItem | undefined) =>
    fixedCharts(target).map((chart) => chart.name);

  it("draws event loop lag for Node and GC time for Java in the middle", () => {
    expect(names(item())).toEqual([
      "runtime.heap.used_bytes",
      "runtime.event_loop.lag_p99_ms",
      "http.requests.duration_p99_ms",
    ]);
    expect(fixedCharts(java)[1]).toEqual({
      name: "runtime.gc.time_ms",
      title: "GC 시간",
      unit: "msPerMinute",
    });
    // 상세를 받기 전에는 Node와 같습니다.
    expect(names(undefined)).toEqual(names(item()));
  });

  it("does not offer the GC time again as the fourth chart", () => {
    const value = (name: string) => ({
      name,
      kind: "counter" as const,
      value: 1,
      ts: 1,
      receivedAt: 1,
    });
    expect(
      fourthChartOptions([
        value("runtime.gc.time_ms"),
        value("runtime.gc.count"),
      ]).map((option) => option.name),
    ).toEqual(["runtime.gc.count"]);
  });
});

describe("metricUnit and formatDisplayValue", () => {
  it.each([
    ["app.orders.processed", "counter", "perMinute"],
    ["runtime.event_loop.lag_p99_ms", "gauge", "ms"],
    ["runtime.rss_bytes", "gauge", "megabytes"],
    ["app.queue.length", "gauge", "number"],
  ] as const)("%s is %s", (name, kind, unit) => {
    expect(metricUnit(name, kind)).toBe(unit);
  });

  it("formats drawn values", () => {
    expect(formatDisplayValue(92.4, "megabytes")).toBe("92 MB");
    expect(formatDisplayValue(1240, "ms")).toBe("1,240 ms");
    expect(formatDisplayValue(2.5, "perMinute")).toBe("2.5/분");
    expect(formatDisplayValue(600, "perMinute")).toBe("600/분");
    expect(formatDisplayValue(1240, "msPerMinute")).toBe("1,240 ms/분");
    expect(formatDisplayValue(1.234, "number")).toBe("1.23");
    expect(formatDisplayValue(null, "number")).toBe("—");
  });
});

describe("chartSeries", () => {
  const body: MetricSeriesBody = {
    serverTime: 30_000,
    since: 0,
    staleAfterMs: 15_000,
    metrics: [
      { name: "runtime.heap.used_bytes", kind: "gauge" },
      { name: "app.orders.processed", kind: "counter" },
    ],
    pods: [
      {
        pod: POD,
        times: [10_000, 10_001, 20_000],
        values: [
          [1024 * 1024, null, 2 * 1024 * 1024],
          [null, null, 0.5],
        ],
      },
      {
        pod: { namespace: "shop", name: "orders-2" },
        times: [12_000, 20_000],
        values: [
          [3 * 1024 * 1024, 4 * 1024 * 1024],
          [1, 1],
        ],
      },
    ],
  };

  it("joins pods on one x axis and converts units", () => {
    expect(chartSeries(body, "runtime.heap.used_bytes", "megabytes")).toEqual({
      data: [
        [10_000, 10_001, 12_000, 20_000],
        [1, null, null, 2],
        [undefined, undefined, 3, 4],
      ],
      hasOwnData: true,
      last: 2,
      lastAt: 20_000,
    });
    expect(chartSeries(body, "app.orders.processed", "perMinute")?.last).toBe(
      30,
    );
    expect(chartSeries(body, "app.none", "number")).toBeUndefined();
  });

  it("knows when only the other pods sent the metric", () => {
    const series = chartSeries(
      {
        ...body,
        pods: [
          { pod: POD, times: [1], values: [[null], [null]] },
          ...body.pods.slice(1),
        ],
      },
      "runtime.heap.used_bytes",
      "megabytes",
    );
    expect(series?.hasOwnData).toBe(false);
    expect(series?.last).toBeUndefined();
  });

  it("widens a break over the other pods' times", () => {
    const series = chartSeries(
      {
        ...body,
        metrics: [{ name: "app.queue.length", kind: "gauge" }],
        pods: [
          {
            pod: POD,
            times: [1, 2, 8, 9],
            values: [[1, null, 2, 3]],
          },
          {
            pod: { namespace: "shop", name: "orders-2" },
            times: [3, 5, 7, 10],
            values: [[4, 5, 6, 7]],
          },
        ],
      },
      "app.queue.length",
      "number",
    );
    expect(series?.data).toEqual([
      [1, 2, 3, 5, 7, 8, 9, 10],
      // 끊긴 곳(2) 뒤의 다른 Pod 시각(3, 5, 7)도 비고, 끊기지 않은 곳(10)은 그대로입니다.
      [1, null, null, null, null, 2, 3, undefined],
      // 다른 Pod의 시각만 낀 곳은 이어 그립니다.
      [undefined, undefined, 4, 5, 6, undefined, undefined, 7],
    ]);
  });
});

describe("currentValue", () => {
  const body = { serverTime: 100_000, staleAfterMs: 15_000 };

  it("hides a value older than the limit", () => {
    expect(currentValue({ last: 3, lastAt: 85_000 }, body)).toBe(3);
    expect(currentValue({ last: 3, lastAt: 84_999 }, body)).toBeUndefined();
    expect(
      currentValue({ last: undefined, lastAt: undefined }, body),
    ).toBeUndefined();
  });
});

describe("isolatedIndexes", () => {
  it("finds values that no line reaches", () => {
    // 1과 2는 이어지고, 3은 앞뒤가 끊겼고, 4와 5는 다른 Pod 시각을 건너 이어집니다.
    expect(
      isolatedIndexes([1, 2, null, 3, null, 4, undefined, 5, null, 6]),
    ).toEqual([3, 9]);
    expect(isolatedIndexes([undefined, 7, undefined])).toEqual([1]);
    expect(isolatedIndexes([null, undefined])).toEqual([]);
  });
});

describe("nearestValueIndex", () => {
  it("finds the closest number around the cursor", () => {
    const values = [undefined, 5, null, undefined, 7];
    expect(nearestValueIndex(values, 1)).toBe(1);
    expect(nearestValueIndex(values, 2)).toBe(1);
    expect(nearestValueIndex(values, 3)).toBe(4);
    expect(nearestValueIndex([null, undefined], 0)).toBeUndefined();
  });
});

describe("restartMarks", () => {
  it("returns new instance connections inside the period", () => {
    const body = detail({
      connections: [
        { instanceId: OLD, change: "connected", at: 1_000, newInstance: true },
        { instanceId: OLD, change: "disconnected", at: 2_000 },
        { instanceId: OLD, change: "connected", at: 3_000, newInstance: false },
        { instanceId: NEW, change: "connected", at: 4_000, newInstance: true },
      ],
    });
    expect(restartMarks(body, 2_000)).toEqual([4_000]);
  });
});

describe("podFacts", () => {
  it("lists deployment, ip and age", () => {
    expect(podFacts(item(), 90_000, (ms) => `${ms / 1000}초`)).toEqual([
      "orders",
      "10.1.0.47",
      "나이 90초",
    ]);
    expect(
      podFacts(item({ deployment: undefined, kube: undefined }), 1, String),
    ).toEqual([]);
  });
});
