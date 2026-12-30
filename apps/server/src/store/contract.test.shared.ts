// 저장소 어댑터가 모두 지켜야 하는 동작입니다. memory.test.ts와 postgres.test.ts가 함께 씁니다(docs/guides/T32.md 결정 19).
import type { PodRef } from "@glasspod/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PodSummary } from "../cluster.js";
import {
  MAX_ACTIONS,
  MAX_CONNECTIONS_PER_POD,
  MAX_EVENTS_PER_POD,
  MAX_KUBE_EVENTS_PER_POD,
  MAX_METRICS_PER_POD,
  MAX_RULE_FIRINGS,
  MAX_STATUS_CHANGES_PER_POD,
} from "./store.js";
import type {
  ActionRecord,
  ConnectionRecord,
  EventRecord,
  KubeEventRecord,
  MetricsRecord,
  RuleFiringRecord,
  StatusChangeRecord,
  Store,
} from "./store.js";

const POD: PodRef = { namespace: "shop", name: "orders-1" };
const OTHER: PodRef = { namespace: "shop", name: "orders-2" };

function metrics(receivedAt: number, pod: PodRef = POD): MetricsRecord {
  return {
    pod,
    instanceId: "a",
    seq: receivedAt,
    ts: receivedAt,
    receivedAt,
    values: [{ name: "runtime.heap.used_bytes", kind: "gauge", value: 1 }],
  };
}

function event(ts: number, receivedAt: number, name = "app.x"): EventRecord {
  return {
    pod: POD,
    instanceId: "a",
    seq: receivedAt,
    ts,
    receivedAt,
    level: "info",
    name,
    count: 1,
  };
}

function change(at: number, pod: PodRef = POD): StatusChangeRecord {
  return { pod, at, status: "ok", severity: "none", previous: "no-sdk" };
}

function kubeEvent(
  uid: string,
  lastAt: number,
  receivedAt: number,
  count = 1,
): KubeEventRecord {
  return {
    pod: POD,
    uid,
    type: "Warning",
    reason: "Unhealthy",
    message: "Readiness probe failed",
    count,
    lastAt,
    receivedAt,
  };
}

function summary(name: string): PodSummary {
  return {
    namespace: "shop",
    name,
    uid: `uid-${name}`,
    phase: "Running",
    ready: false,
    terminating: true,
    restarts: 1,
    waiting: undefined,
    lastTermination: {
      container: "app",
      reason: "OOMKilled",
      exitCode: 137,
      finishedAt: undefined,
    },
    ip: "10.1.0.9",
    replicaSet: "orders-5f7c9",
    createdAt: undefined,
  };
}

function actionRecord(
  requestedAt: number,
  pod: PodRef = POD,
  id = `a-${requestedAt}`,
): ActionRecord {
  return {
    id,
    action: "restart-pod",
    target: { kind: "pod", ...pod, uid: "u" },
    actor: { kind: "user" },
    requestedAt,
    finishedAt: requestedAt + 5,
    result: "succeeded",
  };
}

// create는 비어 있는 저장소를 새로 만듭니다.
export function describeStoreContract(
  label: string,
  create: () => Promise<Store>,
): void {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe(`${label} records`, () => {
    beforeEach(() => {
      // 서버 로그가 테스트 출력에 섞이지 않게 합니다.
      vi.spyOn(console, "log").mockImplementation(() => {});
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    it("keeps records per pod and filters them by received time", async () => {
      const store = await create();
      await store.addMetrics(metrics(1_000));
      await store.addMetrics(metrics(2_000));
      await store.addMetrics(metrics(3_000, OTHER));
      await store.addConnection({
        pod: POD,
        instanceId: "a",
        change: "connected",
        at: 500,
      });

      const records = await store.podRecords(POD, 2_000);
      expect(records.metrics.map((record) => record.receivedAt)).toEqual([
        2_000,
      ]);
      expect(records.connections).toEqual([]);
      expect((await store.podRecords(POD, 0)).connections).toHaveLength(1);
      expect((await store.podRecords(OTHER, 0)).metrics).toHaveLength(1);
      expect(
        await store.podRecords({ namespace: "shop", name: "nope" }, 0),
      ).toEqual({
        metrics: [],
        events: [],
        connections: [],
        deletions: [],
        statusChanges: [],
        kubeEvents: [],
      });
    });

    it("gives back every field of the records it was given", async () => {
      const store = await create();
      const withData: EventRecord = {
        ...event(1_000, 1_100),
        level: "error",
        message: "DB timeout after 1000ms",
        count: 3,
        data: { errorType: "TimeoutError", fatal: false, nested: [1, null] },
      };
      const connection: ConnectionRecord = {
        pod: POD,
        instanceId: "a",
        change: "connected",
        at: 1_000,
        newInstance: false,
        sdk: "node@0.1.0",
        app: { name: "orders", version: "1.2.3" },
      };
      const values: MetricsRecord = {
        ...metrics(1_000),
        values: [
          { name: "app.orders.created", kind: "counter", value: 7 },
          {
            name: "app.orders.failed",
            kind: "counter",
            value: 1,
            increase: 1,
            reset: true,
          },
          { name: "runtime.cpu.user_ms", kind: "gauge", value: 0.25 },
        ],
      };
      await store.addEvent(withData);
      await store.addConnection(connection);
      await store.addMetrics(values);
      await store.addStatusChange(change(1_000));
      await store.addKubeEvent(kubeEvent("probe", 1_000, 1_000));
      await store.addDeletedPod({ pod: summary("orders-1"), deletedAt: 1_000 });

      expect(await store.podRecords(POD, 0)).toEqual({
        metrics: [values],
        events: [withData],
        connections: [connection],
        deletions: [{ pod: summary("orders-1"), deletedAt: 1_000 }],
        statusChanges: [change(1_000)],
        kubeEvents: [kubeEvent("probe", 1_000, 1_000)],
      });
    });

    it("keeps pods apart even when names contain a slash", async () => {
      const store = await create();
      await store.addMetrics(metrics(1, { namespace: "a/b", name: "c" }));
      await store.addMetrics(metrics(2, { namespace: "a", name: "b/c" }));
      expect((await store.stats()).pods).toBe(2);
    });

    it("returns events in the order they happened", async () => {
      const store = await create();
      // 다시 연결한 뒤 받은 event는 ts가 앞선 event보다 이를 수 있습니다.
      await store.addEvent(event(5_000, 5_000, "app.first"));
      await store.addEvent(event(1_000, 6_000, "app.buffered"));
      await store.addEvent(event(5_000, 7_000, "app.same-ts"));

      const { events } = await store.podRecords(POD, 0);
      expect(events.map((record) => record.name)).toEqual([
        "app.buffered",
        "app.first",
        "app.same-ts",
      ]);
    });

    it("drops the oldest records over the per-pod limits and counts them", async () => {
      const store = await create();
      for (let index = 0; index < MAX_EVENTS_PER_POD + 3; index += 1) {
        await store.addEvent(event(index, index));
      }
      for (let index = 0; index < MAX_METRICS_PER_POD + 2; index += 1) {
        await store.addMetrics(metrics(index));
      }
      for (let index = 0; index < MAX_CONNECTIONS_PER_POD + 1; index += 1) {
        await store.addConnection({
          pod: POD,
          instanceId: "a",
          change: "connected",
          at: index,
        });
      }

      const { events, metrics: kept } = await store.podRecords(POD, 0);
      expect(events).toHaveLength(MAX_EVENTS_PER_POD);
      expect(events[0]?.receivedAt).toBe(3);
      expect(kept[0]?.receivedAt).toBe(2);
      const stats = await store.stats();
      expect(stats).toMatchObject({
        events: MAX_EVENTS_PER_POD,
        metrics: MAX_METRICS_PER_POD,
        connections: MAX_CONNECTIONS_PER_POD,
        droppedEvents: 3,
        droppedMetrics: 2,
        droppedConnections: 1,
      });
      // 기록 종류마다 처음 한 번만 경고합니다.
      expect(console.warn).toHaveBeenCalledTimes(3);
    });

    it("prunes records older than the cutoff and reports pods with nothing left", async () => {
      const store = await create();
      await store.addMetrics(metrics(1_000));
      await store.addEvent(event(500, 1_500));
      await store.addMetrics(metrics(3_000));
      await store.addMetrics(metrics(1_000, OTHER));

      const result = await store.prune(2_000);
      expect(result.expiredPods).toEqual([OTHER]);
      const records = await store.podRecords(POD, 0);
      expect(records.metrics.map((record) => record.receivedAt)).toEqual([
        3_000,
      ]);
      expect(records.events).toEqual([]);
      expect(await store.stats()).toMatchObject({ pods: 1, metrics: 1 });
    });

    it("keeps deleted pods until they expire", async () => {
      const store = await create();
      await store.addDeletedPod({ pod: summary("orders-2"), deletedAt: 2_000 });
      await store.addDeletedPod({ pod: summary("orders-1"), deletedAt: 1_000 });

      const deleted = await store.deletedPods(0);
      expect(deleted.map((record) => record.pod.name)).toEqual([
        "orders-1",
        "orders-2",
      ]);
      expect(deleted[0]?.pod.lastTermination?.reason).toBe("OOMKilled");
      expect((await store.podRecords(POD, 0)).deletions).toHaveLength(1);
      expect((await store.stats()).deletedPods).toBe(2);

      const result = await store.prune(1_500);
      expect(result.expiredPods).toEqual([POD]);
      expect((await store.deletedPods(0)).map((r) => r.pod.name)).toEqual([
        "orders-2",
      ]);
    });

    it("keeps status changes per pod and lists them by time and namespace", async () => {
      const store = await create();
      const elsewhere: PodRef = { namespace: "pay", name: "api-1" };
      await store.addStatusChange(change(2_000, OTHER));
      await store.addStatusChange(change(1_000));
      await store.addStatusChange(change(3_000, elsewhere));
      await store.addStatusChange(change(2_000));

      const all = await store.statusChanges(0);
      expect(all.map((record) => [record.pod.name, record.at])).toEqual([
        ["orders-1", 1_000],
        ["orders-2", 2_000],
        ["orders-1", 2_000],
        ["api-1", 3_000],
      ]);
      expect(
        (await store.statusChanges(1_500, "shop")).map((record) => record.at),
      ).toEqual([2_000, 2_000]);
      expect(
        (await store.podRecords(POD, 1_500)).statusChanges.map((r) => r.at),
      ).toEqual([2_000]);
      expect(await store.stats()).toMatchObject({ pods: 3, statusChanges: 4 });
    });

    it("drops the oldest status changes over the limit and prunes them", async () => {
      const store = await create();
      for (let index = 0; index < MAX_STATUS_CHANGES_PER_POD + 2; index += 1) {
        await store.addStatusChange(change(index));
      }
      const kept = await store.statusChanges(0);
      expect(kept).toHaveLength(MAX_STATUS_CHANGES_PER_POD);
      expect(kept[0]?.at).toBe(2);
      expect(await store.stats()).toMatchObject({ droppedStatusChanges: 2 });
      expect(console.warn).toHaveBeenCalledTimes(1);

      // 판단 변화만 남은 Pod(SDK 없음)도 다 지워지면 기록이 없는 Pod로 알립니다.
      const result = await store.prune(MAX_STATUS_CHANGES_PER_POD + 2);
      expect(result.expiredPods).toEqual([POD]);
      expect(await store.statusChanges(0)).toEqual([]);
    });

    it("replaces kube events with the same uid and returns them by last time", async () => {
      const store = await create();
      await store.addKubeEvent(kubeEvent("probe", 1_000, 1_000));
      await store.addKubeEvent(kubeEvent("kill", 1_500, 1_500));
      // 같은 Event의 횟수가 늘어 다시 옴: 하나로 남고 마지막 시각이 바뀝니다.
      await store.addKubeEvent(kubeEvent("probe", 3_000, 3_000, 4));

      const { kubeEvents } = await store.podRecords(POD, 0);
      expect(kubeEvents.map((record) => [record.uid, record.count])).toEqual([
        ["kill", 1],
        ["probe", 4],
      ]);
      expect(await store.stats()).toMatchObject({ kubeEvents: 2 });

      // 30분은 받은 시각으로 셉니다. 다시 받은 Event는 늦게 지워집니다.
      await store.prune(2_000);
      expect(
        (await store.podRecords(POD, 0)).kubeEvents.map((record) => record.uid),
      ).toEqual(["probe"]);
    });

    it("drops the oldest kube events over the limit", async () => {
      const store = await create();
      for (let index = 0; index < MAX_KUBE_EVENTS_PER_POD + 1; index += 1) {
        await store.addKubeEvent(kubeEvent(`e${index}`, index, index));
      }
      const { kubeEvents } = await store.podRecords(POD, 0);
      expect(kubeEvents).toHaveLength(MAX_KUBE_EVENTS_PER_POD);
      expect(kubeEvents[0]?.uid).toBe("e1");
      expect(await store.stats()).toMatchObject({ droppedKubeEvents: 1 });
    });
  });

  describe(`${label} actions`, () => {
    beforeEach(() => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    it("returns actions in request order and filters by namespace and pod", async () => {
      const store = await create();
      await store.addAction(actionRecord(30, OTHER));
      await store.addAction(actionRecord(10));
      await store.addAction(actionRecord(20, { namespace: "pay", name: "x" }));
      expect((await store.actions()).map((item) => item.requestedAt)).toEqual([
        10, 20, 30,
      ]);
      expect(
        (await store.actions({ namespace: "shop" })).map((item) => item.id),
      ).toEqual(["a-10", "a-30"]);
      expect(
        (await store.actions({ pod: POD })).map((item) => item.id),
      ).toEqual(["a-10"]);
    });

    it("keeps the latest actions only and is not pruned by the 30-minute rule", async () => {
      const store = await create();
      for (let index = 0; index < MAX_ACTIONS + 3; index += 1) {
        await store.addAction(actionRecord(index));
      }
      await store.prune(Number.MAX_SAFE_INTEGER);
      const actions = await store.actions();
      expect(actions).toHaveLength(MAX_ACTIONS);
      expect(actions[0]?.requestedAt).toBe(3);
      const stats = await store.stats();
      expect(stats.actions).toBe(MAX_ACTIONS);
      expect(stats.droppedActions).toBe(3);
    });

    it("does not let an old action stored late push out a newer one", async () => {
      const store = await create();
      for (let index = 0; index < MAX_ACTIONS; index += 1) {
        await store.addAction(actionRecord(100 + index));
      }
      await store.addAction(actionRecord(1));
      const actions = await store.actions();
      expect(actions).toHaveLength(MAX_ACTIONS);
      expect(actions[0]?.requestedAt).toBe(100);
    });
  });

  describe(`${label} rule firings`, () => {
    beforeEach(() => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    function firing(
      id: string,
      at: number,
      pod: PodRef = POD,
    ): RuleFiringRecord {
      return {
        id,
        rule: "stalled-restart",
        mode: "notify",
        at,
        action: "restart-pod",
        target: { kind: "pod", ...pod, uid: `uid-${pod.name}` },
        pod,
        deployment: "orders",
        conditions: [],
        outcome: "notified",
      };
    }

    it("keeps firings in firing order even when an auto firing arrives late", async () => {
      const store = await create();
      await store.addRuleFiring(firing("a", 10));
      await store.addRuleFiring(firing("c", 30, OTHER));
      // 자동 실행은 조치가 끝난 뒤 들어오지만 자리는 발동한 시각입니다.
      await store.addRuleFiring(firing("b", 20));
      expect((await store.ruleFirings()).map((item) => item.id)).toEqual([
        "a",
        "b",
        "c",
      ]);
      expect(
        (await store.ruleFirings({ pod: OTHER })).map((item) => item.id),
      ).toEqual(["c"]);
      expect(await store.ruleFirings({ namespace: "pay" })).toEqual([]);
    });

    it("keeps the latest firings only and is not pruned by the 30-minute rule", async () => {
      const store = await create();
      for (let index = 0; index < MAX_RULE_FIRINGS + 2; index += 1) {
        await store.addRuleFiring(firing(`f${index}`, index));
      }
      await store.prune(Number.MAX_SAFE_INTEGER);
      const firings = await store.ruleFirings();
      expect(firings).toHaveLength(MAX_RULE_FIRINGS);
      expect(firings[0]?.at).toBe(2);
      expect(await store.stats()).toMatchObject({
        ruleFirings: MAX_RULE_FIRINGS,
        droppedRuleFirings: 2,
      });
    });
  });
}
