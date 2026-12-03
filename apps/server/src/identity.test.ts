import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClusterState } from "./cluster.js";
import type { PodSummary } from "./cluster.js";
import {
  VERIFY_WAIT_MS,
  awaitIdentity,
  checkPodIdentity,
  chooseAgentVerify,
} from "./identity.js";
import type { IdentityCheck } from "./identity.js";

const claim = { namespace: "shop", name: "orders-1" };

function pod(fields: Partial<PodSummary> = {}): PodSummary {
  return {
    namespace: "shop",
    name: "orders-1",
    uid: "u-1",
    phase: "Running",
    ready: true,
    terminating: false,
    restarts: 0,
    waiting: undefined,
    lastTermination: undefined,
    ip: "10.1.0.25",
    replicaSet: undefined,
    createdAt: undefined,
    ...fields,
  };
}

function clusterWith(summary?: PodSummary, watching = true): ClusterState {
  const cluster = new ClusterState();
  cluster.setWatchingPods("shop", watching);
  if (summary !== undefined) {
    cluster.pods.set(summary);
  }
  return cluster;
}

function check(cluster: ClusterState, remote: string | undefined) {
  return checkPodIdentity(claim, remote, cluster, ["shop"]);
}

describe("checkPodIdentity", () => {
  it("accepts the pod IP, also as an IPv4-mapped address", () => {
    const cluster = clusterWith(pod());
    expect(check(cluster, "::ffff:10.1.0.25")).toEqual({ verified: true });
    expect(check(cluster, "10.1.0.25")).toEqual({ verified: true });
  });

  it("accepts any pod IP and another spelling of an IPv6 address", () => {
    const cluster = clusterWith(pod({ otherIps: ["fd00::0001"] }));
    expect(check(cluster, "fd00:0:0:0:0:0:0:1")).toEqual({ verified: true });
  });

  it("accepts a terminating pod that still runs", () => {
    const cluster = clusterWith(pod({ terminating: true }));
    expect(check(cluster, "::ffff:10.1.0.25").verified).toBe(true);
  });

  it.each([
    ["another address", clusterWith(pod()), "::ffff:10.1.0.26", true],
    ["loopback", clusterWith(pod()), "::ffff:127.0.0.1", true],
    ["no pod IP yet", clusterWith(pod({ ip: undefined })), "10.1.0.25", true],
    [
      "a finished pod with the same IP",
      clusterWith(pod({ phase: "Succeeded" })),
      "10.1.0.25",
      false,
    ],
    ["an unknown remote address", clusterWith(pod()), undefined, false],
  ])("rejects %s as pod-ip-mismatch", (_name, cluster, remote, mayChange) => {
    expect(check(cluster, remote)).toMatchObject({
      verified: false,
      reason: "pod-ip-mismatch",
      mayChange,
    });
  });

  it("tells a missing pod from a namespace it cannot see", () => {
    expect(check(clusterWith(), "10.1.0.25")).toMatchObject({
      reason: "unknown-pod",
      mayChange: true,
    });
    expect(check(clusterWith(undefined, false), "10.1.0.25")).toMatchObject({
      reason: "cannot-verify",
      mayChange: true,
    });
    expect(
      checkPodIdentity(claim, "10.1.0.25", clusterWith(pod()), ["pay"]),
    ).toMatchObject({ reason: "cannot-verify", mayChange: false });
  });

  it("keeps verifying known pods while the watch is failing", () => {
    expect(check(clusterWith(pod(), false), "10.1.0.25").verified).toBe(true);
  });
});

describe("awaitIdentity", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function run(cluster: ClusterState) {
    const results: [IdentityCheck, boolean][] = [];
    const cancel = awaitIdentity(
      () => check(cluster, "::ffff:10.1.0.25"),
      (result, waited) => results.push([result, waited]),
    );
    return { results, cancel };
  }

  it("answers at once when waiting cannot change the result", () => {
    const { results } = run(clusterWith(pod()));
    expect(results).toEqual([[{ verified: true }, false]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("accepts once the pod IP arrives and stops looking", () => {
    const cluster = clusterWith(pod({ ip: undefined }));
    const { results } = run(cluster);
    vi.advanceTimersByTime(700);
    expect(results).toEqual([]);
    cluster.pods.set(pod());
    vi.advanceTimersByTime(100);
    expect(results).toEqual([[{ verified: true }, true]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up after the wait with the last reason", () => {
    const { results } = run(clusterWith());
    vi.advanceTimersByTime(VERIFY_WAIT_MS - 1);
    expect(results).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(results).toMatchObject([[{ reason: "unknown-pod" }, true]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never answers after it is cancelled", () => {
    const cluster = clusterWith();
    const { results, cancel } = run(cluster);
    cancel();
    cluster.pods.set(pod());
    vi.advanceTimersByTime(VERIFY_WAIT_MS * 2);
    expect(results).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("chooseAgentVerify", () => {
  it("verifies by default only inside a cluster", () => {
    expect(chooseAgentVerify(undefined, "in-cluster")).toBe("pod-ip");
    expect(chooseAgentVerify(undefined, "kubeconfig")).toBe("off");
    expect(chooseAgentVerify(undefined, "disabled")).toBe("off");
  });

  it("follows the setting, but cannot verify without kubernetes", () => {
    expect(chooseAgentVerify("off", "in-cluster")).toBe("off");
    expect(chooseAgentVerify("pod-ip", "kubeconfig")).toBe("pod-ip");
    expect(() => chooseAgentVerify("pod-ip", "disabled")).toThrow(
      /GLASSPOD_AGENT_VERIFY=pod-ip needs a kubernetes connection/,
    );
  });
});
