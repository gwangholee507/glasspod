import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClusterState } from "./cluster.js";
import type { PodSummary } from "./cluster.js";
import {
  VERIFY_WAIT_MS,
  awaitIdentity,
  checkPodIdentity,
  checkTokenPod,
  checkTokenRequest,
  chooseAgentVerify,
  judgeTokenReview,
  podIpVerifier,
  tokenVerifier,
} from "./identity.js";
import type { IdentityCheck, IdentityRequest } from "./identity.js";
import type { TokenIdentity, TokenReviewResult } from "./token-review.js";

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

  it("never turns token on by default, and needs kubernetes for it", () => {
    expect(chooseAgentVerify(undefined, "in-cluster")).toBe("pod-ip");
    expect(chooseAgentVerify("token", "in-cluster")).toBe("token");
    expect(chooseAgentVerify("token", "kubeconfig")).toBe("token");
    expect(() => chooseAgentVerify("token", "disabled")).toThrow(
      /GLASSPOD_AGENT_VERIFY=token needs a kubernetes connection/,
    );
  });
});

describe("podIpVerifier", () => {
  it("checks the remote address like checkPodIdentity", () => {
    const verifier = podIpVerifier(clusterWith(pod()), ["shop"]);
    expect(verifier.method).toBe("pod-ip");
    const results: [IdentityCheck, boolean][] = [];
    verifier.verify(
      { pod: claim, remote: "::ffff:10.1.0.25", token: undefined },
      (result, waited) => results.push([result, waited]),
    );
    expect(results).toEqual([[{ verified: true }, false]]);
  });
});

// ---- 토큰(T30) ----

const identity: TokenIdentity = {
  namespace: "shop",
  serviceAccount: "default",
  podName: "orders-1",
  podUid: "u-1",
};
// JWT 모양의 시험용 값입니다.
const TOKEN = "aaa.bbb.ccc";

function request(fields: Partial<IdentityRequest> = {}): IdentityRequest {
  return { pod: claim, remote: "127.0.0.1", token: TOKEN, ...fields };
}

describe("checkTokenRequest", () => {
  it("lets a watched namespace with a JWT-shaped token through", () => {
    expect(checkTokenRequest(request(), ["shop"])).toBeUndefined();
  });

  it.each([
    ["a namespace that is not watched", request(), ["pay"], "cannot-verify"],
    [
      "a hello without a token",
      request({ token: undefined }),
      ["shop"],
      "token-missing",
    ],
    [
      "a token that is not a JWT",
      request({ token: "not a token" }),
      ["shop"],
      "token-invalid",
    ],
    [
      "a token with two parts",
      request({ token: "aaa.bbb" }),
      ["shop"],
      "token-invalid",
    ],
    [
      "a token over the length limit",
      request({ token: `${"a".repeat(4096)}.b.c` }),
      ["shop"],
      "token-invalid",
    ],
  ])(
    "refuses %s before asking kubernetes",
    (_name, req, namespaces, reason) => {
      expect(checkTokenRequest(req, namespaces)).toMatchObject({
        verified: false,
        reason,
        mayChange: false,
      });
    },
  );

  it("does not look at the remote address", () => {
    expect(
      checkTokenRequest(request({ remote: undefined }), ["shop"]),
    ).toBeUndefined();
  });
});

describe("judgeTokenReview", () => {
  it("maps kubernetes results to reasons", () => {
    expect(
      judgeTokenReview({ kind: "unavailable", detail: "http 403" }, claim),
    ).toMatchObject({ reason: "cannot-verify", detail: "http 403" });
    expect(
      judgeTokenReview({ kind: "invalid", detail: "expired" }, claim),
    ).toMatchObject({ reason: "token-invalid", detail: "expired" });
  });

  it("accepts a token for the claimed pod", () => {
    expect(judgeTokenReview({ kind: "identity", identity }, claim)).toEqual({
      identity,
    });
  });

  it.each([
    ["another pod", { ...identity, podName: "orders-2" }],
    ["another namespace", { ...identity, namespace: "pay" }],
  ])("refuses a token for %s", (_name, other) => {
    expect(
      judgeTokenReview({ kind: "identity", identity: other }, claim),
    ).toMatchObject({ reason: "token-pod-mismatch", mayChange: false });
  });
});

describe("checkTokenPod", () => {
  it("accepts the pod with the same uid, also while terminating", () => {
    expect(checkTokenPod(identity, clusterWith(pod()))).toEqual({
      verified: true,
    });
    expect(
      checkTokenPod(identity, clusterWith(pod({ terminating: true }))).verified,
    ).toBe(true);
  });

  it("does not need the pod to have an IP", () => {
    expect(
      checkTokenPod(identity, clusterWith(pod({ ip: undefined }))).verified,
    ).toBe(true);
  });

  it("tells a missing pod from a namespace it cannot see, and waits for both", () => {
    expect(checkTokenPod(identity, clusterWith())).toMatchObject({
      reason: "unknown-pod",
      mayChange: true,
    });
    expect(
      checkTokenPod(identity, clusterWith(undefined, false)),
    ).toMatchObject({
      reason: "cannot-verify",
      mayChange: true,
    });
  });

  it("refuses a finished pod at once", () => {
    expect(
      checkTokenPod(identity, clusterWith(pod({ phase: "Failed" }))),
    ).toMatchObject({ reason: "token-pod-mismatch", mayChange: false });
  });

  it("waits when kubernetes still has an older pod with the same name", () => {
    expect(
      checkTokenPod(identity, clusterWith(pod({ uid: "u-old" }))),
    ).toMatchObject({ reason: "token-pod-mismatch", mayChange: true });
  });
});

describe("tokenVerifier", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // 시험용 TokenReview입니다. 부른 횟수와 중단 여부를 봅니다.
  function reviewer(result: Promise<TokenReviewResult>) {
    const calls: { token: string; signal: AbortSignal }[] = [];
    const review = (token: string, signal: AbortSignal) => {
      calls.push({ token, signal });
      return result;
    };
    return { review, calls };
  }

  function run(
    cluster: ClusterState,
    result: Promise<TokenReviewResult>,
    req = request(),
  ) {
    const { review, calls } = reviewer(result);
    const verifier = tokenVerifier({ review, cluster, namespaces: ["shop"] });
    const results: [IdentityCheck, boolean][] = [];
    const cancel = verifier.verify(req, (done, waited) =>
      results.push([done, waited]),
    );
    return { verifier, results, cancel, calls };
  }

  const good: TokenReviewResult = { kind: "identity", identity };

  it("is named token", () => {
    expect(
      tokenVerifier({
        review: async () => good,
        cluster: clusterWith(),
        namespaces: [],
      }).method,
    ).toBe("token");
  });

  it("answers without calling kubernetes when the request is refused early", () => {
    const { results, calls } = run(
      clusterWith(pod()),
      Promise.resolve(good),
      request({ token: undefined }),
    );
    expect(calls).toHaveLength(0);
    expect(results).toMatchObject([[{ reason: "token-missing" }, false]]);
  });

  it("accepts a good token for a known pod, whatever the remote address", async () => {
    const { results, calls } = run(
      clusterWith(pod()),
      Promise.resolve(good),
      request({ remote: "::ffff:127.0.0.1" }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((call) => call.token)).toEqual([TOKEN]);
    expect(results).toEqual([[{ verified: true }, true]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refuses at once when kubernetes does not accept the token", async () => {
    const { results } = run(
      clusterWith(pod()),
      Promise.resolve({ kind: "invalid", detail: "expired" }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toMatchObject([[{ reason: "token-invalid" }, true]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("answers cannot-verify when the review call throws", async () => {
    const { results } = run(
      clusterWith(pod()),
      Promise.reject(new Error("boom")),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toMatchObject([[{ reason: "cannot-verify" }, true]]);
  });

  it("waits for the pod to reach the watch, then accepts", async () => {
    const cluster = clusterWith();
    const { results } = run(cluster, Promise.resolve(good));
    await vi.advanceTimersByTimeAsync(700);
    expect(results).toEqual([]);
    cluster.pods.set(pod());
    await vi.advanceTimersByTimeAsync(100);
    expect(results).toEqual([[{ verified: true }, true]]);
  });

  it("spends the time the review took out of the same 5 seconds", async () => {
    const cluster = clusterWith();
    let finish: (result: TokenReviewResult) => void = () => {};
    const { results } = run(
      cluster,
      new Promise<TokenReviewResult>((resolve) => {
        finish = resolve;
      }),
    );
    await vi.advanceTimersByTimeAsync(3_000);
    finish(good);
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toEqual([]);
    await vi.advanceTimersByTimeAsync(VERIFY_WAIT_MS - 3_000 - 1);
    expect(results).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(results).toMatchObject([[{ reason: "unknown-pod" }, true]]);
  });

  it("aborts the review and never answers after it is cancelled", async () => {
    let finish: (result: TokenReviewResult) => void = () => {};
    const { results, cancel, calls } = run(
      clusterWith(pod()),
      new Promise<TokenReviewResult>((resolve) => {
        finish = resolve;
      }),
    );
    cancel();
    expect(calls[0]?.signal.aborted).toBe(true);
    finish(good);
    await vi.advanceTimersByTimeAsync(VERIFY_WAIT_MS * 2);
    expect(results).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops waiting for the pod when it is cancelled during the wait", async () => {
    const cluster = clusterWith();
    const { results, cancel } = run(cluster, Promise.resolve(good));
    await vi.advanceTimersByTimeAsync(300);
    cancel();
    cluster.pods.set(pod());
    await vi.advanceTimersByTimeAsync(VERIFY_WAIT_MS);
    expect(results).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
