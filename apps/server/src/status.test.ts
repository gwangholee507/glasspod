import { describe, expect, it } from "vitest";
import type { PodSummary } from "./cluster.js";
import type { AppState } from "./pods.js";
import {
  RESTART_CLOCK_TOLERANCE_MS,
  RESTART_WINDOW_MS,
  judgePod,
  pickRestartCauses,
  recentRestart,
  stallLimitMs,
} from "./status.js";
import type { JudgeInput } from "./status.js";
import type { EventRecord } from "./store/store.js";

const NOW = 100_000_000;
// 판단용 시각입니다. 벽시계와 다른 값이라 두 시각을 섞으면 테스트가 실패합니다(docs/guides/T35.md).
const STEADY = 5_000_000;
const INTERVAL_MS = 5000;

// Running·Ready인 Pod입니다.
function pod(fields: Partial<PodSummary> = {}): PodSummary {
  return {
    namespace: "shop",
    name: "orders-1",
    uid: "uid-1",
    phase: "Running",
    ready: true,
    terminating: false,
    restarts: 0,
    waiting: undefined,
    lastTermination: undefined,
    ip: "10.1.0.5",
    replicaSet: "orders-5f7c9",
    createdAt: "2026-11-14T00:00:00Z",
    ...fields,
  };
}

// 연결이 열려 있고 1초 전에 metrics를 받은 SDK 상태입니다.
function app(fields: Partial<AppState> = {}): AppState {
  return {
    pod: { namespace: "shop", name: "orders-1" },
    instanceId: "b",
    sdk: "node@0.1.0",
    app: undefined,
    instanceSince: NOW - 3_600_000,
    previousInstanceId: undefined,
    deletedAt: undefined,
    connected: true,
    connectedAt: NOW - 3_600_000,
    connectedSteadyAt: STEADY - 3_600_000,
    disconnectedAt: undefined,
    lastMessageAt: NOW - 1000,
    lastMetricsAt: NOW - 1000,
    lastMetricsSteadyAt: STEADY - 1000,
    lastSeq: 10,
    missed: 0,
    values: new Map(),
    increases: new Map(),
    errorEvents: [],
    ...fields,
  };
}

function judge(input: Partial<JudgeInput>) {
  return judgePod({
    now: NOW,
    steadyNow: STEADY,
    metricsIntervalMs: INTERVAL_MS,
    app: undefined,
    pod: undefined,
    ...input,
  });
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

describe("judgePod", () => {
  // design.md 7.5 표의 다섯 줄입니다.
  it("follows the table in design.md 7.5", () => {
    expect(judge({ app: app(), pod: pod() })).toEqual({
      status: "ok",
      severity: "none",
    });
    expect(
      judge({ app: app({ lastMetricsSteadyAt: STEADY - 15_000 }), pod: pod() }),
    ).toEqual({
      status: "stalled",
      severity: "critical",
      reason: "no-metrics",
      silentMs: 15_000,
    });
    expect(judge({ app: app({ connected: false }), pod: pod() }).status).toBe(
      "disconnected",
    );
    expect(
      judge({
        app: app({ connected: false }),
        pod: pod({ terminating: true }),
      }),
    ).toEqual({
      status: "terminated",
      severity: "none",
      reason: "terminating",
    });
    expect(
      judge({
        app: app({ connected: false, deletedAt: NOW - 1000 }),
        pod: undefined,
      }),
    ).toEqual({ status: "terminated", severity: "none", reason: "deleted" });
    expect(
      judge({
        app: app({ previousInstanceId: "a", instanceSince: NOW - 2000 }),
        pod: pod({
          restarts: 1,
          lastTermination: {
            container: "app",
            reason: "Error",
            exitCode: 1,
            finishedAt: iso(NOW - 3000),
          },
        }),
      }),
    ).toEqual({
      status: "restarted",
      severity: "warning",
      reason: "Error",
      restart: {
        at: NOW - 3000,
        reason: "Error",
        exitCode: 1,
        previousInstanceId: "a",
      },
    });
  });

  it("counts three periods from the last metrics, or from the connection", () => {
    expect(stallLimitMs(5000)).toBe(15_000);
    expect(
      judge({ app: app({ lastMetricsSteadyAt: STEADY - 14_999 }) }).status,
    ).toBe("ok");
    // 연결한 뒤 metrics가 아직 없으면 연결 시각부터 셉니다.
    expect(
      judge({
        app: app({
          lastMetricsSteadyAt: undefined,
          connectedSteadyAt: STEADY - 14_999,
        }),
      }).status,
    ).toBe("ok");
    expect(
      judge({
        app: app({
          lastMetricsSteadyAt: undefined,
          connectedSteadyAt: STEADY - 15_000,
        }),
      }),
    ).toMatchObject({ status: "stalled", silentMs: 15_000 });
  });

  it("measures the silence with the steady clock and rounds it", () => {
    // 벽시계로는 방금 받았지만 판단용 시계로는 15초가 지났습니다(벽시계가 뒤로 뜀).
    expect(
      judge({
        app: app({
          lastMetricsAt: NOW,
          lastMetricsSteadyAt: STEADY - 15_000.4,
        }),
      }),
    ).toMatchObject({ status: "stalled", silentMs: 15_000 });
    // 벽시계로는 한참 지났지만 판단용 시계로는 방금입니다(벽시계가 앞으로 뜀).
    expect(
      judge({
        app: app({
          lastMetricsAt: NOW - 326_000,
          lastMetricsSteadyAt: STEADY - 1_000,
        }),
      }).status,
    ).toBe("ok");
  });

  it("uses the SDK's 1000ms lower bound for short intervals", () => {
    expect(stallLimitMs(200)).toBe(3000);
    const short = { metricsIntervalMs: 200 };
    expect(
      judge({ ...short, app: app({ lastMetricsSteadyAt: STEADY - 2999 }) })
        .status,
    ).toBe("ok");
    expect(
      judge({ ...short, app: app({ lastMetricsSteadyAt: STEADY - 3000 }) })
        .status,
    ).toBe("stalled");
  });

  it("judges from the SDK alone when the pod is not known to Kubernetes", () => {
    expect(judge({ app: app() }).status).toBe("ok");
    expect(judge({ app: app({ connected: false }) }).status).toBe(
      "disconnected",
    );
    expect(
      judge({ app: app({ lastMetricsSteadyAt: STEADY - 20_000 }) }).status,
    ).toBe("stalled");
    expect(
      judge({ app: app({ previousInstanceId: "a", instanceSince: NOW - 10 }) }),
    ).toMatchObject({
      status: "restarted",
      restart: { at: NOW - 10, previousInstanceId: "a" },
    });
  });

  it("follows the pod again when a pod with the same name comes back", () => {
    expect(
      judge({ app: app({ deletedAt: NOW - 1000 }), pod: pod() }).status,
    ).toBe("ok");
  });

  it("judges Kubernetes states the table in design.md 7.5 leaves out", () => {
    expect(
      judge({
        app: app({ connected: false }),
        pod: pod({ ready: false, waiting: "CrashLoopBackOff" }),
      }),
    ).toEqual({
      status: "pod-failing",
      severity: "critical",
      reason: "CrashLoopBackOff",
    });
    expect(
      judge({ pod: pod({ phase: "Pending", waiting: "ImagePullBackOff" }) })
        .reason,
    ).toBe("ImagePullBackOff");
    expect(judge({ pod: pod({ phase: "Failed" }) })).toMatchObject({
      status: "pod-failing",
      reason: "Failed",
    });
    expect(judge({ pod: pod({ phase: "Succeeded" }) })).toMatchObject({
      status: "terminated",
      reason: "Succeeded",
    });
    expect(judge({ pod: pod({ phase: "Pending", ready: false }) })).toEqual({
      status: "starting",
      severity: "none",
      reason: "Pending",
    });
    // 크래시 뒤 새 컨테이너를 만드는 중이면 연결 끊김이 아니라 시작 중입니다.
    expect(
      judge({
        app: app({ connected: false }),
        pod: pod({ ready: false, waiting: "ContainerCreating" }),
      }),
    ).toMatchObject({ status: "starting", reason: "ContainerCreating" });
    expect(judge({ app: app(), pod: pod({ ready: false }) })).toEqual({
      status: "not-ready",
      severity: "warning",
    });
    expect(judge({ pod: pod() })).toEqual({
      status: "no-sdk",
      severity: "none",
    });
  });

  it("puts the higher row first when several rows match", () => {
    const crashed = {
      restarts: 2,
      lastTermination: {
        container: "app",
        reason: "OOMKilled",
        exitCode: 137,
        finishedAt: iso(NOW - 60_000),
      },
    };
    // 종료 중이면 SDK가 멈춰 있어도 종료됨입니다.
    expect(
      judge({
        app: app({ lastMetricsSteadyAt: STEADY - 60_000 }),
        pod: pod({ terminating: true, waiting: "CrashLoopBackOff" }),
      }).status,
    ).toBe("terminated");
    expect(
      judge({
        app: app({ lastMetricsSteadyAt: STEADY - 60_000 }),
        pod: pod({ waiting: "CrashLoopBackOff" }),
      }).status,
    ).toBe("pod-failing");
    // 멈춤과 끊김은 재시작보다 먼저이고, 재시작 정보는 그대로 붙습니다.
    expect(
      judge({
        app: app({ lastMetricsSteadyAt: STEADY - 60_000 }),
        pod: pod(crashed),
      }),
    ).toMatchObject({
      status: "stalled",
      restart: { reason: "OOMKilled", exitCode: 137 },
    });
    expect(
      judge({ app: app({ connected: false }), pod: pod(crashed) }).status,
    ).toBe("disconnected");
    // 재시작은 준비 안 됨보다 먼저입니다.
    expect(
      judge({ app: app(), pod: pod({ ...crashed, ready: false }) }).status,
    ).toBe("restarted");
    // SDK가 없는 Pod도 쿠버네티스가 알린 재시작은 판단합니다.
    expect(judge({ pod: pod(crashed) }).status).toBe("restarted");
  });

  it("keeps a restart for 30 minutes", () => {
    const restartedAt = (finishedAt: number) =>
      pod({
        restarts: 1,
        lastTermination: {
          container: "app",
          reason: "Error",
          exitCode: 1,
          finishedAt: iso(finishedAt),
        },
      });
    expect(
      judge({ app: app(), pod: restartedAt(NOW - RESTART_WINDOW_MS) }).status,
    ).toBe("restarted");
    expect(
      judge({ app: app(), pod: restartedAt(NOW - RESTART_WINDOW_MS - 1000) }),
    ).toEqual({ status: "ok", severity: "none" });
    expect(
      judge({
        app: app({
          previousInstanceId: "a",
          instanceSince: NOW - RESTART_WINDOW_MS - 1,
        }),
        pod: pod(),
      }).status,
    ).toBe("ok");
    // 재시작 횟수가 0이면 끝난 컨테이너가 있어도 재시작이 아닙니다.
    expect(
      judge({
        app: app(),
        pod: pod({ ...restartedAt(NOW - 1000), restarts: 0 }),
      }).status,
    ).toBe("ok");
  });

  it("uses whichever restart signal arrives first", () => {
    // SDK가 새 instance로 먼저 붙고, 쿠버네티스는 아직 재시작 횟수를 올리지 않았습니다.
    expect(
      judge({
        app: app({ previousInstanceId: "a", instanceSince: NOW - 500 }),
        pod: pod(),
      }),
    ).toEqual({
      status: "restarted",
      severity: "warning",
      restart: { at: NOW - 500, previousInstanceId: "a" },
    });
    // 쿠버네티스가 먼저 알리고 새 SDK는 아직 붙지 않았습니다(연결이 끊긴 채 Running이면 끊김이 먼저).
    expect(
      judge({
        app: app({ connected: false }),
        pod: pod({
          restarts: 1,
          lastTermination: {
            container: "app",
            reason: "Error",
            exitCode: 1,
            finishedAt: iso(NOW - 500),
          },
        }),
      }),
    ).toMatchObject({
      status: "disconnected",
      restart: { at: NOW - 500, reason: "Error", exitCode: 1 },
    });
  });
});

describe("recentRestart", () => {
  // 쿠버네티스가 알린 마지막 종료입니다.
  const terminatedAt = (finishedAt: number) =>
    pod({
      restarts: 1,
      lastTermination: {
        container: "app",
        reason: "Error",
        exitCode: 1,
        finishedAt: iso(finishedAt),
      },
    });
  const KUBE = { at: NOW - 3000, reason: "Error", exitCode: 1 };

  // T44: 새 instance가 붙기 전에는 추적 중인 instance가 방금 죽은 것입니다.
  it("takes the tracked instance as the dead one before a new instance attaches (first restart)", () => {
    expect(
      recentRestart(
        app({ instanceId: "a", connected: false, instanceSince: NOW - 60_000 }),
        terminatedAt(NOW - 3000),
        NOW,
      ),
    ).toEqual({ ...KUBE, previousInstanceId: "a", awaitingInstance: true });
  });

  it("takes the tracked instance, not the one before it, on a later restart", () => {
    expect(
      recentRestart(
        app({
          instanceId: "b",
          previousInstanceId: "a",
          connected: false,
          instanceSince: NOW - 60_000,
        }),
        terminatedAt(NOW - 3000),
        NOW,
      ),
    ).toEqual({ ...KUBE, previousInstanceId: "b", awaitingInstance: true });
  });

  it("keeps the dead instance when the new instance attaches", () => {
    const restart = recentRestart(
      app({
        instanceId: "c",
        previousInstanceId: "b",
        instanceSince: NOW - 1000,
      }),
      terminatedAt(NOW - 3000),
      NOW,
    );
    expect(restart).toEqual({ ...KUBE, previousInstanceId: "b" });
    expect(restart).not.toHaveProperty("awaitingInstance");
  });

  it("does not take a connected instance as dead even when the clocks disagree", () => {
    // 종료 시각이 새 instance가 붙은 시각보다 늦게 보여도(시계가 어긋남) 연결된 instance는 죽은 것이 아닙니다.
    const restart = recentRestart(
      app({
        instanceId: "c",
        previousInstanceId: "b",
        instanceSince: NOW - 5000,
      }),
      terminatedAt(NOW - 3000),
      NOW,
    );
    expect(restart?.previousInstanceId).toBe("b");
    expect(restart).not.toHaveProperty("awaitingInstance");
  });

  it("leaves a disconnect alone when the termination is older than the tracked instance", () => {
    // 네트워크만 끊겼습니다. 쿠버네티스의 종료는 이 instance가 붙기 전(앞 재시작)의 것입니다.
    const restart = recentRestart(
      app({
        instanceId: "b",
        previousInstanceId: "a",
        connected: false,
        instanceSince: NOW - 60_000,
      }),
      terminatedAt(NOW - 120_000),
      NOW,
    );
    expect(restart).toEqual({
      at: NOW - 120_000,
      reason: "Error",
      exitCode: 1,
      previousInstanceId: "a",
    });
    expect(restart).not.toHaveProperty("awaitingInstance");
  });

  it("does not wait for a new instance while the pod is being deleted", () => {
    // 지우거나 롤아웃하는 중에 끝난 컨테이너는 재시작이 아니라 종료입니다. 새 instance는 오지 않으므로 앞의 동작 그대로 둡니다.
    const deleting = { ...terminatedAt(NOW - 3000), terminating: true };
    const restart = recentRestart(
      app({
        instanceId: "b",
        previousInstanceId: "a",
        connected: false,
        instanceSince: NOW - 60_000,
      }),
      deleting,
      NOW,
    );
    expect(restart).toEqual({ ...KUBE, previousInstanceId: "a" });
    expect(restart).not.toHaveProperty("awaitingInstance");
    expect(
      recentRestart(
        app({ instanceId: "a", connected: false, instanceSince: NOW - 60_000 }),
        deleting,
        NOW,
      ),
    ).toEqual(KUBE);
  });

  it("allows for the whole second Kubernetes drops from the termination time", () => {
    const since = NOW - 60_000;
    const tracked = app({
      instanceId: "a",
      connected: false,
      instanceSince: since,
    });
    expect(
      recentRestart(
        tracked,
        terminatedAt(since - RESTART_CLOCK_TOLERANCE_MS + 1),
        NOW,
      ),
    ).toMatchObject({ previousInstanceId: "a", awaitingInstance: true });
    expect(
      recentRestart(
        tracked,
        terminatedAt(since - RESTART_CLOCK_TOLERANCE_MS),
        NOW,
      ),
    ).not.toHaveProperty("previousInstanceId");
  });

  it("ignores Kubernetes when there is no restart to see", () => {
    const gone = app({
      instanceId: "a",
      connected: false,
      instanceSince: NOW - 60_000,
    });
    // 쿠버네티스에 없는 Pod(노트북 데모)는 SDK가 새 instance로 붙을 때만 압니다.
    expect(recentRestart(gone, undefined, NOW)).toBeUndefined();
    expect(
      recentRestart(
        app({
          instanceId: "b",
          previousInstanceId: "a",
          connected: false,
          instanceSince: NOW - 60_000,
        }),
        undefined,
        NOW,
      ),
    ).toEqual({ at: NOW - 60_000, previousInstanceId: "a" });
    // 재시작 횟수가 0이거나 종료가 30분보다 오래됐으면 죽은 instance가 아닙니다.
    expect(
      recentRestart(gone, { ...terminatedAt(NOW - 3000), restarts: 0 }, NOW),
    ).toBeUndefined();
    expect(
      recentRestart(gone, terminatedAt(NOW - RESTART_WINDOW_MS - 1000), NOW),
    ).toBeUndefined();
  });

  it("has no instance to name when the SDK never attached", () => {
    expect(recentRestart(undefined, terminatedAt(NOW - 3000), NOW)).toEqual(
      KUBE,
    );
  });
});

describe("pickRestartCauses", () => {
  function event(
    instanceId: string,
    level: EventRecord["level"],
    ts: number,
    name = "exception",
  ): EventRecord {
    return {
      pod: { namespace: "shop", name: "orders-1" },
      instanceId,
      seq: ts,
      ts,
      receivedAt: ts,
      level,
      name,
      count: 1,
    };
  }

  it("picks error and warn of the previous instance, errors first and latest first", () => {
    const events = [
      event("a", "error", 1),
      event("a", "info", 2, "state"),
      event("a", "warn", 3, "app.cache.cleared"),
      event("a", "error", 4),
      event("b", "error", 5),
    ];
    expect(
      pickRestartCauses(events, "a").map((cause) => [cause.level, cause.ts]),
    ).toEqual([
      ["error", 4],
      ["error", 1],
      ["warn", 3],
    ]);
    expect(pickRestartCauses(events, "c")).toEqual([]);
    // info만 있으면 원인 후보가 없습니다(T41).
    expect(pickRestartCauses([event("a", "info", 1, "state")], "a")).toEqual(
      [],
    );
  });

  it("keeps at most five and puts the later one first when ts is the same", () => {
    const events = Array.from({ length: 7 }, (_, index) => ({
      ...event("a", "error", 10),
      seq: index,
    }));
    const causes = pickRestartCauses(events, "a");
    expect(causes.map((cause) => cause.seq)).toEqual([6, 5, 4, 3, 2]);
    // 고르는 동안 받은 배열을 바꾸지 않습니다.
    expect(events.map((item) => item.seq)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});
