import type {
  ActionItem,
  HelloMessage,
  PodRef,
  RuleFiring,
  RulesView,
} from "@glasspod/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClusterState } from "./cluster.js";
import type { PodSummary } from "./cluster.js";
import { fakeClock } from "./fake-clock.js";
import { PodFeed, filterChanges, rulesIn } from "./feed.js";
import { AppStates } from "./pods.js";
import type { AppConnection } from "./pods.js";
import { StatusMonitor } from "./status-monitor.js";
import { MemoryStore } from "./store/memory.js";

function connection(pod: PodRef): AppConnection {
  const hello: HelloMessage = {
    type: "hello",
    seq: 0,
    ts: 1,
    protocol: 1,
    sdk: { lang: "node", version: "0.1.0" },
    pod,
    instanceId: `i-${pod.name}`,
  };
  return { hello };
}

function summary(namespace: string, name: string): PodSummary {
  return {
    namespace,
    name,
    uid: `uid-${name}`,
    phase: "Running",
    ready: true,
    terminating: false,
    restarts: 0,
    waiting: undefined,
    lastTermination: undefined,
    ip: undefined,
    replicaSet: undefined,
    createdAt: undefined,
  };
}

function setup(namespaces: string[] = ["shop"]) {
  const clock = fakeClock(10_000);
  const store = new MemoryStore();
  const apps = new AppStates(store, clock);
  const cluster = new ClusterState();
  const statuses = new StatusMonitor({
    apps,
    cluster,
    store,
    metricsIntervalMs: 5000,
    clock,
  });
  const feed = new PodFeed({
    statuses,
    apps,
    cluster,
    namespaces,
    metricsIntervalMs: 5000,
    clock,
  });
  const tick = () => feed.refresh(statuses.evaluate());
  return { clock, apps, cluster, statuses, feed, tick };
}

describe("PodFeed", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps list metrics when the wall clock jumps and drops them after three periods", () => {
    const { apps, cluster, clock, feed, tick } = setup();
    const pod = { namespace: "shop", name: "orders-1" };
    cluster.pods.set(summary(pod.namespace, pod.name));
    const conn = connection(pod);
    apps.connect(conn);
    apps.receive(conn, {
      type: "metrics",
      seq: 1,
      ts: 1,
      values: [{ name: "runtime.heap.used_bytes", kind: "gauge", value: 42 }],
    });
    tick();
    clock.jumpWall(326_000);
    expect(tick()).toMatchObject({ serverTime: 336_000, pods: [] });
    expect(feed.list().pods[0]?.metrics).toEqual({ heapUsedBytes: 42 });
    clock.now += 15_001;
    tick();
    expect(feed.list().pods[0]?.metrics).toEqual({});
  });

  it("sends new pods once and then only what changed", () => {
    const { apps, cluster, clock, feed, tick } = setup();
    cluster.pods.set(summary("shop", "orders-2"));
    cluster.pods.set(summary("shop", "orders-1"));
    cluster.deployments.set({
      namespace: "shop",
      name: "orders",
      uid: "d",
      desired: 2,
      ready: 2,
      available: 2,
    });

    const first = tick();
    expect(first.pods.map((item) => item.pod.name)).toEqual([
      "orders-1",
      "orders-2",
    ]);
    expect(first.deployments).toHaveLength(1);
    expect(first.statusChanges.map((change) => change.status)).toEqual([
      "no-sdk",
      "no-sdk",
    ]);
    expect(first.namespaces).toBeUndefined();

    // 아무것도 바뀌지 않으면 빈 변화입니다.
    clock.now = 11_000;
    const quiet = tick();
    expect(quiet).toMatchObject({
      serverTime: 11_000,
      pods: [],
      removedPods: [],
      deployments: [],
      removedDeployments: [],
      statusChanges: [],
    });

    // HPA가 붙으면 그 Deployment 항목이 바뀝니다(docs/guides/T24.md 결정 10).
    clock.now = 11_500;
    cluster.hpas.set({
      namespace: "shop",
      name: "orders",
      uid: "h",
      target: "orders",
      minReplicas: 2,
      maxReplicas: 4,
    });
    expect(tick().deployments).toEqual([
      {
        namespace: "shop",
        name: "orders",
        uid: "d",
        desired: 2,
        ready: 2,
        available: 2,
        hpa: { name: "orders", minReplicas: 2, maxReplicas: 4 },
      },
    ]);

    // 한 Pod에 SDK가 붙고, 다른 Pod와 Deployment가 사라집니다.
    clock.now = 12_000;
    apps.connect(connection({ namespace: "shop", name: "orders-1" }));
    cluster.pods.delete("shop", "orders-2");
    cluster.deployments.delete("shop", "orders");
    const changed = tick();
    expect(changed.pods.map((item) => [item.pod.name, item.status])).toEqual([
      ["orders-1", "ok"],
    ]);
    expect(changed.removedPods).toEqual([
      { namespace: "shop", name: "orders-2" },
    ]);
    expect(changed.removedDeployments).toEqual([
      { namespace: "shop", name: "orders" },
    ]);
    expect(changed.statusChanges).toMatchObject([
      { pod: { name: "orders-1" }, status: "ok", previous: "no-sdk" },
    ]);

    expect(feed.list()).toMatchObject({
      serverTime: 12_000,
      namespaces: ["shop"],
      deployments: [],
      pods: [{ pod: { name: "orders-1" }, status: "ok" }],
    });
    expect(feed.item({ namespace: "shop", name: "orders-2" })).toBeUndefined();
  });

  it("lists watched namespaces first and reports new ones", () => {
    const { apps, cluster, clock, feed, tick } = setup(["shop", "billing"]);
    cluster.pods.set(summary("shop", "orders-1"));
    tick();
    expect(feed.list().namespaces).toEqual(["shop", "billing"]);

    // watch하지 않는 namespace의 SDK가 붙으면 목록 뒤에 이름순으로 붙습니다.
    clock.now = 11_000;
    apps.connect(connection({ namespace: "zeta", name: "z-1" }));
    apps.connect(connection({ namespace: "alpha", name: "a-1" }));
    const changes = tick();
    expect(changes.namespaces).toEqual(["shop", "billing", "alpha", "zeta"]);
    expect(feed.list("alpha").pods.map((item) => item.pod.name)).toEqual([
      "a-1",
    ]);
    expect(feed.list("alpha").namespaces).toEqual([
      "shop",
      "billing",
      "alpha",
      "zeta",
    ]);
    expect(feed.list("nowhere").pods).toEqual([]);
  });
});

function action(namespace: string, name: string): ActionItem {
  return {
    id: `a-${namespace}-${name}`,
    action: "restart-pod",
    target: { kind: "pod", namespace, name, uid: `uid-${name}` },
    actor: { kind: "user" },
    requestedAt: 1,
    finishedAt: 2,
    result: "succeeded",
  };
}

describe("PodFeed actions", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends a finished action once in the next changes", () => {
    const { feed, tick } = setup();
    tick();
    feed.queueAction(action("shop", "orders-1"));
    expect(tick().actions.map((item) => item.id)).toEqual(["a-shop-orders-1"]);
    expect(tick().actions).toEqual([]);
  });

  it("lists the action namespaces", () => {
    const { clock, statuses, apps, cluster } = setup();
    const feed = new PodFeed({
      statuses,
      apps,
      cluster,
      namespaces: ["shop", "pay"],
      actionNamespaces: ["shop"],
      metricsIntervalMs: 5000,
      clock,
    });
    expect(feed.list().actionNamespaces).toEqual(["shop"]);
    expect(feed.list("pay").actionNamespaces).toEqual(["shop"]);
  });
});

describe("PodFeed rules", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function ruleView(matching: number): RulesView {
    return {
      file: { path: "/rules.yaml", loadedAt: 1 },
      rules: [
        {
          name: "stalled-restart",
          mode: "notify",
          target: { namespace: "shop", deployment: "orders" },
          when: [{ signal: "status", statuses: ["stalled"], forMs: 30_000 }],
          action: { kind: "restart" },
          cooldownMs: 600_000,
          state: {
            matching: Array.from({ length: matching }, (_, index) => ({
              pod: { namespace: "shop", name: `orders-${index}` },
              since: 1,
              readyAt: 2,
            })),
            firedLastHour: 0,
          },
          notes: [],
        },
      ],
    };
  }

  it("sends the rule view only when it changed, and firings once", () => {
    const { clock, statuses, apps, cluster } = setup();
    const view = { current: ruleView(0) };
    const feed = new PodFeed({
      statuses,
      apps,
      cluster,
      namespaces: ["shop"],
      metricsIntervalMs: 5000,
      clock,
      rules: { view: () => view.current },
    });
    expect(feed.refresh().rules).toEqual(ruleView(0));
    expect(feed.refresh().rules).toBeUndefined();
    view.current = ruleView(1);
    const firing = { id: "f1", target: { namespace: "shop" } } as RuleFiring;
    feed.queueRuleFiring(firing);
    const changes = feed.refresh();
    expect(changes.rules).toEqual(ruleView(1));
    expect(changes.ruleFirings).toEqual([firing]);
    expect(feed.refresh().ruleFirings).toEqual([]);
  });

  it("keeps only the rules of a namespace and the whole file state", () => {
    const view = ruleView(0);
    expect(rulesIn(view, "pay")).toEqual({ file: view.file, rules: [] });
    expect(rulesIn(view, "shop")).toEqual(view);
    expect(rulesIn(view, undefined)).toBe(view);
  });
});

describe("filterChanges", () => {
  const base = {
    serverTime: 1,
    pods: [],
    removedPods: [],
    deployments: [],
    removedDeployments: [],
    statusChanges: [],
    actions: [],
    ruleFirings: [],
  };

  it("keeps only the namespace and drops empty changes", () => {
    const changes = {
      ...base,
      removedPods: [
        { namespace: "shop", name: "a" },
        { namespace: "pay", name: "b" },
      ],
    };
    expect(filterChanges(changes, "shop")?.removedPods).toEqual([
      { namespace: "shop", name: "a" },
    ]);
    expect(filterChanges(changes, "else")).toBeUndefined();
    expect(filterChanges(changes, undefined)).toBe(changes);
    expect(filterChanges(base, undefined)).toBeUndefined();
  });

  it("keeps only the actions of the namespace", () => {
    const changes = {
      ...base,
      actions: [action("shop", "a"), action("pay", "b")],
    };
    expect(
      filterChanges(changes, "shop")?.actions.map((item) => item.id),
    ).toEqual(["a-shop-a"]);
    expect(filterChanges(changes, "else")).toBeUndefined();
  });

  it("keeps the rule firings and rules of the namespace", () => {
    const firing = (namespace: string) =>
      ({ id: namespace, target: { namespace } }) as RuleFiring;
    const changes = {
      ...base,
      ruleFirings: [firing("shop"), firing("pay")],
      rules: { file: {}, rules: [] },
    };
    expect(
      filterChanges(changes, "shop")?.ruleFirings.map((item) => item.id),
    ).toEqual(["shop"]);
    // 규칙 보기가 바뀌었으면 그 namespace에 규칙이 없어도 파일 상태를 보냅니다.
    expect(
      filterChanges({ ...changes, ruleFirings: [] }, "else")?.rules,
    ).toEqual({ file: {}, rules: [] });
  });

  it("always passes a new namespace list", () => {
    expect(
      filterChanges({ ...base, namespaces: ["shop", "pay"] }, "else"),
    ).toEqual({ ...base, namespaces: ["shop", "pay"] });
  });
});
