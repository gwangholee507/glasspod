import { describe, expect, it } from "vitest";
import type { PodSummary } from "./cluster.js";
import type { AppState, CounterIncrease, LatestValue } from "./pods.js";
import type { PodStatusEntry } from "./status-monitor.js";
import type {
  EventRecord,
  MetricsRecord,
  PodRecords,
  StoredMetric,
} from "./store/store.js";
import {
  MAX_SERIES_SIBLINGS,
  deploymentItem,
  listMetrics,
  metricSeriesBody,
  metricValues,
  parseMetricsQuery,
  parseNamespaceQuery,
  podDetail,
  podItem,
  podSeries,
  seriesPods,
} from "./views.js";

const NOW = 1_000_000;
// 판단용 시각입니다. 벽시계와 다른 값이라 두 시각을 섞으면 테스트가 실패합니다(docs/guides/T35.md).
const STEADY = 500_000;
// 목록 지표의 오래된 값 기준입니다(지표 주기 5초의 3주기).
const FRESH_MS = 15_000;
const POD = { namespace: "shop", name: "orders-1" };

function gauge(value: number): LatestValue {
  return {
    kind: "gauge",
    value,
    ts: NOW - 900,
    receivedAt: NOW - 1_000,
    receivedSteadyAt: STEADY - 1_000,
  };
}

function app(
  values: Record<string, LatestValue> = {},
  increases: Record<string, CounterIncrease[]> = {},
  fields: Partial<AppState> = {},
): AppState {
  return {
    pod: POD,
    instanceId: "b",
    sdk: "node@0.1.0",
    app: { name: "orders" },
    instanceSince: NOW - 60_000,
    previousInstanceId: "a",
    deletedAt: undefined,
    connected: true,
    connectedAt: NOW - 60_000,
    connectedSteadyAt: STEADY - 60_000,
    disconnectedAt: undefined,
    lastMessageAt: NOW - 1_000,
    lastMetricsAt: NOW - 1_000,
    lastMetricsSteadyAt: STEADY - 1_000,
    lastSeq: 12,
    missed: 0,
    values: new Map(Object.entries(values)),
    increases: new Map(Object.entries(increases)),
    errorEvents: [],
    ...fields,
  };
}

function summary(fields: Partial<PodSummary> = {}): PodSummary {
  return {
    namespace: "shop",
    name: "orders-1",
    uid: "uid-1",
    phase: "Running",
    ready: true,
    terminating: false,
    restarts: 1,
    waiting: undefined,
    lastTermination: {
      container: "app",
      reason: "OOMKilled",
      exitCode: 137,
      finishedAt: "2026-11-16T00:00:00Z",
    },
    ip: "10.1.0.5",
    replicaSet: "orders-5f7c9",
    createdAt: "2026-11-15T00:00:00Z",
    ...fields,
  };
}

function entry(fields: Partial<PodStatusEntry> = {}): PodStatusEntry {
  return {
    pod: POD,
    status: "restarted",
    severity: "warning",
    reason: "OOMKilled",
    since: NOW - 30_000,
    deployment: "orders",
    restart: {
      at: NOW - 31_000,
      reason: "OOMKilled",
      exitCode: 137,
      previousInstanceId: "a",
    },
    ...fields,
  };
}

function event(
  instanceId: string,
  ts: number,
  level: EventRecord["level"],
): EventRecord {
  return {
    pod: POD,
    instanceId,
    seq: ts,
    ts,
    receivedAt: ts,
    level,
    name: level === "error" ? "exception" : "state",
    count: 1,
  };
}

describe("listMetrics", () => {
  it("reads the last values and sums 5xx of the last minute", () => {
    const metrics = listMetrics(
      app(
        {
          "runtime.event_loop.lag_p99_ms": gauge(10.6),
          "runtime.heap.used_bytes": gauge(21_000_000),
          "runtime.heap.limit_bytes": gauge(540_000_000),
          "http.requests.duration_p99_ms": gauge(31.2),
          "http.requests.errors_total": { ...gauge(9), kind: "counter" },
        },
        {
          "http.requests.errors_total": [
            { steadyAt: STEADY - 61_000, increase: 100 },
            { steadyAt: STEADY - 60_000, increase: 2 },
            { steadyAt: STEADY - 5_000, increase: 3 },
          ],
        },
      ),
      STEADY,
      FRESH_MS,
    );
    expect(metrics).toEqual({
      eventLoopP99Ms: 10.6,
      heapUsedBytes: 21_000_000,
      heapLimitBytes: 540_000_000,
      httpP99Ms: 31.2,
      http5xxPerMinute: 5,
    });
  });

  it("leaves out metrics the instance does not send", () => {
    expect(listMetrics(undefined, STEADY, FRESH_MS)).toEqual({});
    expect(
      listMetrics(
        app({ "runtime.heap.used_bytes": gauge(1) }),
        STEADY,
        FRESH_MS,
      ),
    ).toEqual({ heapUsedBytes: 1 });
    // counter가 있으면 최근 1분에 늘어난 것이 없어도 0입니다.
    expect(
      listMetrics(
        app({ "http.requests.errors_total": { ...gauge(0), kind: "counter" } }),
        STEADY,
        FRESH_MS,
      ),
    ).toEqual({ http5xxPerMinute: 0 });
  });

  it("sums the GC time of the last minute while the counter is fresh", () => {
    const increases = {
      "runtime.gc.time_ms": [
        { steadyAt: STEADY - 61_000, increase: 500 },
        { steadyAt: STEADY - 30_000, increase: 8 },
        { steadyAt: STEADY - 5_000, increase: 4 },
      ],
    };
    const counter: LatestValue = { ...gauge(900), kind: "counter" };
    expect(
      listMetrics(
        app({ "runtime.gc.time_ms": counter }, increases),
        STEADY,
        FRESH_MS,
      ),
    ).toEqual({ gcTimeMsPerMinute: 12 });
    expect(
      listMetrics(
        app(
          {
            "runtime.gc.time_ms": {
              ...counter,
              receivedSteadyAt: STEADY - FRESH_MS - 1,
            },
          },
          increases,
        ),
        STEADY,
        FRESH_MS,
      ),
    ).toEqual({});
  });

  it("leaves out values older than three metrics periods", () => {
    // 요청이 끊긴 Pod는 요청 p99를 더 받지 않아 마지막 값이 오래됩니다(docs/guides/T34.md 결정 4).
    const stale = (value: number): LatestValue => ({
      ...gauge(value),
      receivedSteadyAt: STEADY - FRESH_MS - 1,
    });
    expect(
      listMetrics(
        app(
          {
            "runtime.heap.used_bytes": gauge(5),
            "http.requests.duration_p99_ms": stale(31),
            "http.requests.errors_total": { ...stale(9), kind: "counter" },
          },
          {
            "http.requests.errors_total": [
              { steadyAt: STEADY - 20_000, increase: 3 },
            ],
          },
        ),
        STEADY,
        FRESH_MS,
      ),
    ).toEqual({ heapUsedBytes: 5 });
    // 딱 3주기 된 값은 씁니다.
    expect(
      listMetrics(
        app({
          "http.requests.duration_p99_ms": {
            ...gauge(31),
            receivedSteadyAt: STEADY - FRESH_MS,
          },
        }),
        STEADY,
        FRESH_MS,
      ),
    ).toEqual({ httpP99Ms: 31 });
  });
});

describe("podItem", () => {
  it("does not put steady times into the bodies", () => {
    const state = app({ "app.queue.length": gauge(1) });
    const item = podItem(entry(), summary(), state, STEADY, FRESH_MS);
    const body = JSON.stringify([item, metricValues(state)]);
    expect(body).not.toMatch(/steady/i);
  });

  it("combines the judgment, Kubernetes and the SDK without silentMs", () => {
    const item = podItem(
      entry({ silentMs: 15_000 }),
      summary(),
      app({ "runtime.heap.used_bytes": gauge(5) }),
      STEADY,
      FRESH_MS,
    );
    expect(item).toEqual({
      pod: POD,
      deployment: "orders",
      status: "restarted",
      severity: "warning",
      reason: "OOMKilled",
      since: NOW - 30_000,
      restart: {
        at: NOW - 31_000,
        reason: "OOMKilled",
        exitCode: 137,
        previousInstanceId: "a",
      },
      kube: {
        uid: "uid-1",
        phase: "Running",
        ready: true,
        terminating: false,
        restarts: 1,
        lastTermination: {
          container: "app",
          reason: "OOMKilled",
          exitCode: 137,
          finishedAt: "2026-11-16T00:00:00Z",
        },
        ip: "10.1.0.5",
        replicaSet: "orders-5f7c9",
        createdAt: "2026-11-15T00:00:00Z",
      },
      sdk: {
        connected: true,
        instanceId: "b",
        sdk: "node@0.1.0",
        app: { name: "orders" },
        instanceSince: NOW - 60_000,
        connectedAt: NOW - 60_000,
        lastMetricsAt: NOW - 1_000,
        missed: 0,
      },
      metrics: { heapUsedBytes: 5 },
    });
    // JSON으로 바꿔도 undefined 필드가 남지 않습니다(바뀐 것 비교가 흔들리지 않음).
    expect(JSON.stringify(item)).not.toContain("undefined");
  });

  it("leaves out kube and sdk when the pod is only on one side", () => {
    const item = podItem(
      entry({
        status: "no-sdk",
        severity: "none",
        reason: undefined,
        restart: undefined,
        deployment: undefined,
      }),
      summary({ lastTermination: undefined, ip: undefined }),
      undefined,
      STEADY,
      FRESH_MS,
    );
    expect(item).not.toHaveProperty("sdk");
    expect(item).not.toHaveProperty("deployment");
    expect(item.kube).not.toHaveProperty("lastTermination");
    expect(item.metrics).toEqual({});
    expect(item).not.toHaveProperty("outliers");
  });

  it("adds outliers only when there are some", () => {
    const outlier = {
      metric: "http.requests.duration_p99_ms",
      value: 1003,
      peerMedian: 31,
      peers: 2,
      since: NOW - 20_000,
    };
    expect(
      podItem(entry(), summary(), undefined, STEADY, FRESH_MS, [outlier])
        .outliers,
    ).toEqual([outlier]);
    expect(
      podItem(entry(), summary(), undefined, STEADY, FRESH_MS, []),
    ).not.toHaveProperty("outliers");
  });
});

describe("deploymentItem", () => {
  const summary = {
    namespace: "shop",
    name: "orders",
    uid: "d",
    desired: 2,
    ready: 2,
    available: 2,
  };

  it("keeps rollout flags and the two newest revisions", () => {
    expect(deploymentItem(summary)).toEqual(summary);
    expect(deploymentItem(summary, undefined, [7])).toEqual({
      ...summary,
      revision: 7,
    });
    expect(
      deploymentItem(
        { ...summary, paused: true, rolling: true, recreate: true },
        undefined,
        [7, 6, 5],
      ),
    ).toEqual({
      ...summary,
      paused: true,
      rolling: true,
      recreate: true,
      revision: 7,
      previousRevision: 6,
    });
  });
});

describe("podDetail", () => {
  it("returns values by name and restart causes of the previous instance", () => {
    const records: PodRecords = {
      metrics: [],
      events: [
        event("a", 1, "warn"),
        event("a", 2, "error"),
        event("b", 3, "error"),
      ],
      connections: [],
      deletions: [],
      statusChanges: [
        {
          pod: POD,
          at: NOW - 30_000,
          status: "restarted",
          severity: "warning",
          previous: "disconnected",
        },
      ],
      kubeEvents: [
        {
          pod: POD,
          uid: "e1",
          type: "Warning",
          reason: "BackOff",
          count: 2,
          lastAt: NOW - 20_000,
          receivedAt: NOW - 20_000,
        },
      ],
    };
    const item = podItem(entry(), summary(), undefined, STEADY, FRESH_MS);
    const detail = podDetail(
      item,
      app({
        "runtime.heap.used_bytes": gauge(5),
        "app.queue.length": gauge(2),
      }),
      records,
      NOW,
    );
    expect(detail.values.map((value) => value.name)).toEqual([
      "app.queue.length",
      "runtime.heap.used_bytes",
    ]);
    expect(detail.events.map((value) => value.ts)).toEqual([1, 2, 3]);
    expect(detail.events[0]).not.toHaveProperty("pod");
    expect(
      detail.restartCauses.map((value) => [value.instanceId, value.ts]),
    ).toEqual([
      ["a", 2],
      ["a", 1],
    ]);
    expect(detail.statusChanges).toHaveLength(1);
    expect(detail.kubeEvents).toEqual([
      {
        uid: "e1",
        type: "Warning",
        reason: "BackOff",
        count: 2,
        lastAt: NOW - 20_000,
      },
    ]);
  });

  it("names the dead instance while the new one has not attached", () => {
    // 앞 재시작의 후보(a)가 아니라 방금 죽은 b의 후보를 줍니다(T44).
    const item = podItem(
      entry({
        restart: {
          at: NOW - 3_000,
          reason: "Error",
          exitCode: 1,
          previousInstanceId: "b",
          awaitingInstance: true,
        },
      }),
      summary(),
      undefined,
      STEADY,
      FRESH_MS,
    );
    expect(item.restart).toEqual({
      at: NOW - 3_000,
      reason: "Error",
      exitCode: 1,
      previousInstanceId: "b",
      awaitingInstance: true,
    });
    const detail = podDetail(
      item,
      undefined,
      {
        metrics: [],
        events: [
          event("a", 1, "error"),
          event("b", 2, "warn"),
          event("b", 3, "info"),
        ],
        connections: [],
        deletions: [],
        statusChanges: [],
        kubeEvents: [],
      },
      NOW,
    );
    expect(
      detail.restartCauses.map((value) => [value.instanceId, value.ts]),
    ).toEqual([["b", 2]]);
  });

  it("has no restart causes without a previous instance", () => {
    const item = podItem(
      entry({ restart: undefined }),
      undefined,
      undefined,
      STEADY,
      FRESH_MS,
    );
    const detail = podDetail(
      item,
      undefined,
      {
        metrics: [],
        events: [event("a", 1, "error")],
        connections: [],
        deletions: [],
        statusChanges: [],
        kubeEvents: [],
      },
      NOW,
    );
    expect(detail.restartCauses).toEqual([]);
    expect(detail.values).toEqual([]);
  });
});

describe("parseNamespaceQuery", () => {
  it.each([
    [undefined, { ok: true, namespace: undefined }],
    ["glasspod-demo", { ok: true, namespace: "glasspod-demo" }],
  ])("accepts %o", (value, expected) => {
    expect(parseNamespaceQuery(value)).toEqual(expected);
  });

  it.each([["Bad_Name"], [""], [["a", "b"]], ["a".repeat(64)]])(
    "rejects %o",
    (value) => {
      expect(parseNamespaceQuery(value)).toMatchObject({ ok: false });
    },
  );
});

describe("parseMetricsQuery", () => {
  it("splits names, trims and drops repeats", () => {
    expect(
      parseMetricsQuery(
        "runtime.heap.used_bytes, app.queue.length,app.queue.length",
      ),
    ).toEqual({
      ok: true,
      names: ["runtime.heap.used_bytes", "app.queue.length"],
    });
  });

  it.each([
    [undefined],
    [""],
    [["a.b", "c.d"]],
    ["Bad.Name"],
    ["heap"],
    ["a.b,"],
    [Array.from({ length: 9 }, (_, index) => `app.m${index}`).join(",")],
  ])("rejects %o", (value) => {
    expect(parseMetricsQuery(value).ok).toBe(false);
  });
});

describe("seriesPods", () => {
  function listItem(name: string, deployment?: string, namespace = "shop") {
    return podItem(
      entry({
        pod: { namespace, name },
        deployment,
      }),
      undefined,
      undefined,
      STEADY,
      FRESH_MS,
    );
  }

  function ended(name: string, reason: "deleted" | "terminating") {
    return {
      ...listItem(name, "orders"),
      status: "terminated" as const,
      severity: "none" as const,
      reason,
    };
  }

  it("puts the pod first and then pods of the same deployment by name", () => {
    const item = listItem("orders-b", "orders");
    const items = [
      listItem("orders-c", "orders"),
      item,
      listItem("orders-a", "orders"),
      listItem("other", "payments"),
      listItem("orders-z", "orders", "other-ns"),
      listItem("loose"),
    ];
    expect(seriesPods(item, items).map((pod) => pod.name)).toEqual([
      "orders-b",
      "orders-a",
      "orders-c",
    ]);
  });

  it("draws only the pod itself without a deployment and caps siblings", () => {
    const loose = listItem("loose");
    expect(seriesPods(loose, [loose, listItem("other")])).toEqual([
      { namespace: "shop", name: "loose" },
    ]);
    const item = listItem("orders-0", "orders");
    const many = Array.from({ length: MAX_SERIES_SIBLINGS + 5 }, (_, index) =>
      listItem(`orders-${index + 10}`, "orders"),
    );
    expect(seriesPods(item, [item, ...many])).toHaveLength(
      MAX_SERIES_SIBLINGS + 1,
    );
  });

  it("leaves out deleted siblings before capping", () => {
    // 지워진 Pod의 이름이 앞서므로, 자른 뒤에 빼면 살아 있는 Pod가 빠집니다.
    const deleted = ["orders-a1", "orders-a2", "orders-a3"].map((name) =>
      ended(name, "deleted"),
    );
    const live = Array.from({ length: MAX_SERIES_SIBLINGS }, (_, index) =>
      listItem(`orders-b${index}`, "orders"),
    );
    const item = listItem("orders-c", "orders");
    expect(
      seriesPods(item, [...deleted, ...live, item]).map((pod) => pod.name),
    ).toEqual(["orders-c", ...live.map((other) => other.pod.name)]);
  });

  it("keeps terminating siblings and a deleted pod's own line", () => {
    const own = ended("orders-a", "deleted");
    expect(
      seriesPods(own, [
        own,
        ended("orders-b", "deleted"),
        ended("orders-c", "terminating"),
        listItem("orders-d", "orders"),
      ]).map((pod) => pod.name),
    ).toEqual(["orders-a", "orders-c", "orders-d"]);
  });

  it("compares an isolated pod with its original deployment", () => {
    const isolated = {
      ...listItem("orders-x"),
      kube: {
        uid: "u",
        phase: "Running",
        ready: true,
        terminating: false,
        restarts: 0,
        isolation: { labels: { app: "orders" }, deployment: "orders" },
      },
    };
    expect(
      seriesPods(isolated, [
        isolated,
        listItem("orders-a", "orders"),
        listItem("other", "payments"),
      ]).map((pod) => pod.name),
    ).toEqual(["orders-x", "orders-a"]);
  });
});

describe("podSeries", () => {
  function record(
    receivedAt: number,
    values: StoredMetric[],
    instanceId = "a",
    ts = receivedAt - 100,
  ): MetricsRecord {
    return { pod: POD, instanceId, seq: receivedAt, ts, receivedAt, values };
  }
  const heap = (value: number): StoredMetric => ({
    name: "runtime.heap.used_bytes",
    kind: "gauge",
    value,
  });
  const processed = (
    value: number,
    increase?: number,
    reset?: true,
  ): StoredMetric => ({
    name: "app.orders.processed",
    kind: "counter",
    value,
    ...(increase === undefined ? {} : { increase }),
    ...(reset === undefined ? {} : { reset }),
  });
  const NAMES = ["runtime.heap.used_bytes", "app.orders.processed", "app.none"];

  it("turns records into columns and counters into per-second increases", () => {
    const series = podSeries(
      POD,
      [
        record(10_000, [heap(5), processed(3)]),
        record(15_000, [heap(6), processed(13, 10)]),
        record(20_000, [processed(23, 10)]),
      ],
      NAMES,
      15_000,
    );
    expect(series.times).toEqual([10_000, 15_000, 20_000]);
    expect(series.values).toEqual([
      [5, 6, null],
      // 앞 점이 없으면 null, 그 뒤는 10 / 5초
      [null, 2, 2],
      [null, null, null],
    ]);
  });

  it("breaks the line on a new instance and on a long silence", () => {
    const series = podSeries(
      POD,
      [
        record(10_000, [heap(5), processed(3)]),
        // 3주기(15초)보다 오래 빔
        record(40_000, [heap(6), processed(13, 10)]),
        // 새 instance: counter는 리셋이라 null, 앞 instance의 시각과 견주지 않음
        record(45_000, [heap(1), processed(2, 2, true)], "b"),
        record(50_000, [heap(2), processed(4, 2)], "b"),
      ],
      NAMES.slice(0, 2),
      15_000,
    );
    expect(series.times).toEqual([
      10_000, 10_001, 40_000, 40_001, 45_000, 50_000,
    ]);
    expect(series.values).toEqual([
      [5, null, 6, null, 1, 2],
      [null, null, 1 / 3, null, null, 0.4],
    ]);
  });
});

describe("metricSeriesBody", () => {
  it("reports the kind of each metric someone sent", () => {
    const body = metricSeriesBody(
      ["app.queue.length", "app.none"],
      [
        { pod: POD, records: [] },
        {
          pod: { namespace: "shop", name: "orders-2" },
          records: [
            {
              pod: POD,
              instanceId: "a",
              seq: 1,
              ts: 1,
              receivedAt: 1,
              values: [{ name: "app.queue.length", kind: "gauge", value: 3 }],
            },
          ],
        },
      ],
      15_000,
      NOW,
      NOW - 1_800_000,
    );
    expect(body.metrics).toEqual([
      { name: "app.queue.length", kind: "gauge" },
      { name: "app.none" },
    ]);
    // 화면이 오래된 머리글 값을 가리는 기준은 끊김 기준과 같습니다.
    expect(body.staleAfterMs).toBe(15_000);
    expect(body.pods.map((pod) => pod.pod.name)).toEqual([
      "orders-1",
      "orders-2",
    ]);
    expect(body.pods[1]?.values).toEqual([[3], [null]]);
    expect(body).toMatchObject({ serverTime: NOW, since: NOW - 1_800_000 });
  });
});
