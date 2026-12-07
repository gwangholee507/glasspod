import { ApiException } from "@kubernetes/client-node";
import type { V1TokenReviewStatus } from "@kubernetes/client-node";
import { describe, expect, it } from "vitest";
import type { KubeConnection } from "./kube.js";
import {
  MAX_TOKEN_LENGTH,
  MAX_TOKEN_REVIEWS,
  createTokenReviewer,
  interpretTokenReview,
  isTokenShaped,
} from "./token-review.js";

const AUDIENCE = "glasspod";

// 2026-12-07 로컬 클러스터(Kubernetes 1.34.1)에서 받은 응답의 모양입니다(T30 '사전 확인').
function accepted(
  fields: Partial<V1TokenReviewStatus> = {},
): V1TokenReviewStatus {
  return {
    authenticated: true,
    audiences: [AUDIENCE],
    user: {
      username: "system:serviceaccount:glasspod-demo:default",
      uid: "sa-uid",
      groups: ["system:serviceaccounts", "system:authenticated"],
      extra: {
        "authentication.kubernetes.io/credential-id": ["JTI=abc"],
        "authentication.kubernetes.io/node-name": ["docker-desktop"],
        "authentication.kubernetes.io/pod-name": ["demo-app-1"],
        "authentication.kubernetes.io/pod-uid": ["pod-uid-1"],
      },
    },
    ...fields,
  };
}

describe("interpretTokenReview", () => {
  it("reads the service account and the pod the token is bound to", () => {
    expect(interpretTokenReview(accepted(), AUDIENCE)).toEqual({
      kind: "identity",
      identity: {
        namespace: "glasspod-demo",
        serviceAccount: "default",
        podName: "demo-app-1",
        podUid: "pod-uid-1",
      },
    });
  });

  it("does not take a review that is not authenticated, which kubernetes sends without false", () => {
    const result = interpretTokenReview(
      {
        error:
          '[invalid bearer token, token audiences ["glasspod"] is invalid for the target audiences ["https://kubernetes.default.svc.cluster.local"]]',
      },
      AUDIENCE,
    );
    expect(result).toMatchObject({ kind: "invalid" });
    expect(result.kind === "invalid" && result.detail).toContain(
      "invalid bearer token",
    );
    expect(
      interpretTokenReview({ authenticated: false }, AUDIENCE),
    ).toMatchObject({ kind: "invalid" });
  });

  it("does not take a token for the api server's audience", () => {
    // audiences 없이 리뷰한 기본 마운트 토큰이 통과하는 경우를 막습니다.
    expect(
      interpretTokenReview(
        accepted({
          audiences: ["https://kubernetes.default.svc.cluster.local"],
        }),
        AUDIENCE,
      ),
    ).toMatchObject({ kind: "invalid" });
    expect(
      interpretTokenReview(accepted({ audiences: undefined }), AUDIENCE),
    ).toMatchObject({ kind: "invalid" });
  });

  it("does not take a token that is not bound to a pod", () => {
    const { extra: _extra, ...user } = accepted().user!;
    const result = interpretTokenReview(accepted({ user }), AUDIENCE);
    expect(result).toEqual({
      kind: "invalid",
      detail: "token is not bound to a pod",
    });
    const onlyName = accepted();
    delete onlyName.user!.extra!["authentication.kubernetes.io/pod-uid"];
    expect(interpretTokenReview(onlyName, AUDIENCE)).toMatchObject({
      kind: "invalid",
    });
  });

  it("does not take a user that is not a service account", () => {
    const status = accepted();
    status.user!.username = "kubernetes-admin";
    expect(interpretTokenReview(status, AUDIENCE)).toMatchObject({
      kind: "invalid",
      detail: "token is not a service account token",
    });
  });

  it("says it could not check when the response has no status", () => {
    expect(interpretTokenReview(undefined, AUDIENCE)).toMatchObject({
      kind: "unavailable",
    });
  });
});

describe("isTokenShaped", () => {
  it("accepts three base64url parts and nothing else", () => {
    expect(isTokenShaped("aaa.bbb.ccc")).toBe(true);
    expect(isTokenShaped("a-_.b-_.c-_")).toBe(true);
    for (const text of ["", "aaa", "aaa.bbb", "a.b.c.d", "a b.c.d", "a..c"]) {
      expect(isTokenShaped(text)).toBe(false);
    }
  });

  it("stops at the length limit of the hello schema", () => {
    // 마지막 조각을 늘려 정확히 한도 길이로 맞춥니다.
    const atLimit = `a.b.${"c".repeat(MAX_TOKEN_LENGTH - 4)}`;
    expect(atLimit).toHaveLength(MAX_TOKEN_LENGTH);
    expect(isTokenShaped(atLimit)).toBe(true);
    expect(isTokenShaped(`${atLimit}c`)).toBe(false);
  });
});

// 쿠버네티스 연결을 흉내 냅니다. createTokenReview에 들어온 요청을 모읍니다.
function fakeConnection(
  handler: (body: unknown) => Promise<{ status?: V1TokenReviewStatus }>,
) {
  const bodies: unknown[] = [];
  const api = {
    createTokenReview: (request: { body: unknown }) => {
      bodies.push(request.body);
      return handler(request.body);
    },
  };
  const connection = {
    config: { makeApiClient: () => api },
  } as unknown as KubeConnection;
  return { connection, bodies };
}

describe("createTokenReviewer", () => {
  const signal = new AbortController().signal;

  it("asks for the audience and reads the answer", async () => {
    const { connection, bodies } = fakeConnection(async () => ({
      status: accepted(),
    }));
    const review = createTokenReviewer(connection, { audience: AUDIENCE });
    expect(await review("aaa.bbb.ccc", signal)).toMatchObject({
      kind: "identity",
    });
    expect(bodies).toEqual([
      {
        apiVersion: "authentication.k8s.io/v1",
        kind: "TokenReview",
        spec: { token: "aaa.bbb.ccc", audiences: [AUDIENCE] },
      },
    ]);
  });

  it("says it could not check on an api error, without the token", async () => {
    const { connection } = fakeConnection(async () => {
      throw new ApiException(403, "forbidden", "token aaa.bbb.ccc", {});
    });
    const review = createTokenReviewer(connection, { audience: AUDIENCE });
    const result = await review("aaa.bbb.ccc", signal);
    expect(result).toEqual({
      kind: "unavailable",
      detail: "token review failed: http 403",
    });
    expect(JSON.stringify(result)).not.toContain("aaa.bbb.ccc");
  });

  it("says it could not check on a network error", async () => {
    const { connection } = fakeConnection(async () => {
      throw new Error("connect ECONNREFUSED");
    });
    const review = createTokenReviewer(connection, { audience: AUDIENCE });
    expect(await review("aaa.bbb.ccc", signal)).toMatchObject({
      kind: "unavailable",
      detail: expect.stringContaining("ECONNREFUSED"),
    });
  });

  it("refuses to start more reviews than the limit and frees a slot when one ends", async () => {
    const pending: Array<() => void> = [];
    const { connection, bodies } = fakeConnection(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve({ status: accepted() }));
        }),
    );
    const review = createTokenReviewer(connection, {
      audience: AUDIENCE,
      maxInFlight: 2,
    });
    const first = review("a.b.c", signal);
    const second = review("a.b.d", signal);
    expect(await review("a.b.e", signal)).toMatchObject({
      kind: "unavailable",
      detail: expect.stringContaining("too many"),
    });
    expect(bodies).toHaveLength(2);

    pending[0]?.();
    await first;
    const third = review("a.b.f", signal);
    expect(bodies).toHaveLength(3);
    pending[1]?.();
    pending[2]?.();
    await Promise.all([second, third]);
  });

  it("frees the slot when the review fails", async () => {
    const { connection } = fakeConnection(async () => {
      throw new Error("down");
    });
    const review = createTokenReviewer(connection, {
      audience: AUDIENCE,
      maxInFlight: 1,
    });
    for (let i = 0; i < 3; i++) {
      expect(await review("a.b.c", signal)).toMatchObject({
        detail: expect.stringContaining("down"),
      });
    }
  });

  it("allows a sixteen reviews at once by default", () => {
    expect(MAX_TOKEN_REVIEWS).toBe(16);
  });
});
