// SDK가 hello에 실어 보낸 ServiceAccount 토큰을 쿠버네티스 TokenReview API로 검증합니다
// (design.md 9장, docs/guides/T30.md 결정 8, 9, 13, 14).
// 요청에는 audience를 꼭 넣고 응답의 audience도 확인합니다. 기본 ServiceAccount 토큰(audience가 API 서버)은 받지 않습니다.
// 토큰은 비밀이라 로그와 오류 설명에 쓰지 않습니다.
import { AuthenticationV1Api, Observable } from "@kubernetes/client-node";
import type {
  ConfigurationOptions,
  ObservableMiddleware,
  V1TokenReviewStatus,
} from "@kubernetes/client-node";
import { describeError } from "./kube.js";
import type { KubeConnection } from "./kube.js";

// TokenReview 한 번이 걸려도 되는 시간입니다. 신원 확인 전체(identity.ts의 VERIFY_WAIT_MS 5초)와 SDK의
// welcome 대기(10초)보다 짧아야 합니다. kube-actions.ts의 10초 제한은 넘습니다.
export const TOKEN_REVIEW_TIMEOUT_MS = 3_000;
// 동시에 진행하는 TokenReview의 한도입니다. /agent에 닿는 누구나 서버가 API 서버를 부르게 만들 수 있어서,
// 넘으면 기다리게 하지 않고 확인할 수 없다고 답합니다(결정 14). 거절된 SDK는 최대 30초 간격으로 다시 시도합니다.
export const MAX_TOKEN_REVIEWS = 16;
// hello 스키마의 token 최대 길이입니다(packages/protocol/schema/sdk-message.schema.json).
export const MAX_TOKEN_LENGTH = 4096;

// 쿠버네티스가 bound 토큰의 extra에 넣어 주는 Pod 정보의 키입니다(2026-12-07 1.34.1에서 확인, T30 '사전 확인').
const POD_NAME_KEY = "authentication.kubernetes.io/pod-name";
const POD_UID_KEY = "authentication.kubernetes.io/pod-uid";
const SERVICE_ACCOUNT_USER = /^system:serviceaccount:([^:]+):([^:]+)$/;
// JWT 모양입니다: 점으로 나뉜 세 조각, 각 조각은 base64url 글자입니다.
const TOKEN_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
// 설명은 로그 한 줄에 들어가도록 이 길이까지만 씁니다.
const MAX_DETAIL_LENGTH = 200;

// 토큰이 말하는 신원입니다. Pod에 묶인 토큰만 이 모양이 됩니다.
export interface TokenIdentity {
  namespace: string;
  serviceAccount: string;
  podName: string;
  podUid: string;
}

export type TokenReviewResult =
  // 쿠버네티스가 토큰을 받았고 Pod에 묶여 있음
  | { kind: "identity"; identity: TokenIdentity }
  // 토큰을 받지 않음(만료, audience 다름, 지워진 Pod, Pod에 묶이지 않음 포함)
  | { kind: "invalid"; detail: string }
  // 확인하지 못함(API 오류, 권한 없음, 시간 초과, 동시 한도)
  | { kind: "unavailable"; detail: string };

// 돌려주는 값은 예외 없이 결과로만 알립니다. signal을 중단하면 요청을 끊습니다.
export type TokenReviewer = (
  token: string,
  signal: AbortSignal,
) => Promise<TokenReviewResult>;

// 토큰이 JWT 모양인지 봅니다. 쿠버네티스를 부르기 전에 하는 값싼 검사입니다.
export function isTokenShaped(token: string): boolean {
  return token.length <= MAX_TOKEN_LENGTH && TOKEN_SHAPE.test(token);
}

function truncate(text: string): string {
  return text.length > MAX_DETAIL_LENGTH
    ? `${text.slice(0, MAX_DETAIL_LENGTH)}…`
    : text;
}

// TokenReview 응답을 해석하는 순수 함수입니다. 판단 순서는 docs/guides/T30.md '판단 순서'입니다.
// 거절된 응답은 authenticated가 false가 아니라 없습니다(2026-12-07 확인). 그래서 true일 때만 받습니다.
export function interpretTokenReview(
  status: V1TokenReviewStatus | undefined,
  audience: string,
): TokenReviewResult {
  if (status === undefined) {
    return { kind: "unavailable", detail: "token review has no status" };
  }
  if (status.authenticated !== true) {
    const reason =
      status.error === undefined || status.error === ""
        ? "not authenticated"
        : truncate(status.error);
    return { kind: "invalid", detail: `token was not accepted: ${reason}` };
  }
  // audiences를 요청에 넣었으므로 쿠버네티스는 겹치는 값을 돌려줍니다. 비어 있으면 API 서버용 토큰이라는 뜻이라 받지 않습니다.
  if (!(status.audiences ?? []).includes(audience)) {
    return {
      kind: "invalid",
      detail: `token is not for audience "${audience}"`,
    };
  }
  const user = status.user;
  const match = SERVICE_ACCOUNT_USER.exec(user?.username ?? "");
  if (match === null) {
    return { kind: "invalid", detail: "token is not a service account token" };
  }
  const podName = user?.extra?.[POD_NAME_KEY]?.[0];
  const podUid = user?.extra?.[POD_UID_KEY]?.[0];
  if (
    podName === undefined ||
    podName === "" ||
    podUid === undefined ||
    podUid === ""
  ) {
    // 같은 ServiceAccount를 쓰는 아무 Pod나 다른 Pod 이름을 댈 수 있으므로 Pod에 묶이지 않은 토큰은 받지 않습니다(결정 9).
    return { kind: "invalid", detail: "token is not bound to a pod" };
  }
  return {
    kind: "identity",
    identity: {
      namespace: match[1] ?? "",
      serviceAccount: match[2] ?? "",
      podName,
      podUid,
    },
  };
}

// 요청마다 시간 제한과 중단 신호를 넣는 미들웨어입니다(kube-actions.ts의 timeoutOptions와 같은 방식).
function requestOptions(
  timeoutMs: number,
  signal: AbortSignal,
): ConfigurationOptions<ObservableMiddleware> {
  return {
    middleware: [
      {
        pre: (request) => {
          request.setSignal(
            AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]),
          );
          return new Observable(Promise.resolve(request));
        },
        post: (response) => new Observable(Promise.resolve(response)),
      },
    ],
    middlewareMergeStrategy: "append",
  };
}

export interface TokenReviewerOptions {
  // 서버가 받을 토큰의 audience입니다(GLASSPOD_TOKEN_AUDIENCE).
  audience: string;
  timeoutMs?: number;
  maxInFlight?: number;
}

// 서버의 ServiceAccount(클러스터 안) 또는 GLASSPOD_KUBE_CONTEXT의 kubeconfig로 TokenReview를 부릅니다.
// 이 호출에는 클러스터 범위 권한 authentication.k8s.io tokenreviews create가 필요합니다(deploy/server/rbac-tokenreview.yaml).
export function createTokenReviewer(
  connection: KubeConnection,
  options: TokenReviewerOptions,
): TokenReviewer {
  const api = connection.config.makeApiClient(AuthenticationV1Api);
  const timeoutMs = options.timeoutMs ?? TOKEN_REVIEW_TIMEOUT_MS;
  const maxInFlight = options.maxInFlight ?? MAX_TOKEN_REVIEWS;
  let inFlight = 0;

  return async (token, signal) => {
    if (inFlight >= maxInFlight) {
      return {
        kind: "unavailable",
        detail: `too many token reviews in flight (${maxInFlight})`,
      };
    }
    inFlight += 1;
    try {
      const review = await api.createTokenReview(
        {
          body: {
            apiVersion: "authentication.k8s.io/v1",
            kind: "TokenReview",
            spec: { token, audiences: [options.audience] },
          },
        },
        requestOptions(timeoutMs, signal),
      );
      return interpretTokenReview(review.status, options.audience);
    } catch (error) {
      // describeError는 HTTP 오류는 상태 코드만, 그 밖에는 오류 문구를 씁니다. 요청 본문(토큰)은 담지 않습니다.
      return {
        kind: "unavailable",
        detail: `token review failed: ${describeError(error)}`,
      };
    } finally {
      inFlight -= 1;
    }
  };
}
