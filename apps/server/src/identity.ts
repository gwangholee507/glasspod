// SDK 신원 확인입니다(design.md 9장, docs/guides/T25.md, docs/guides/T30.md).
// pod-ip: hello가 말한 Pod의 쿠버네티스 IP와 실제 접속 IP를 대조합니다.
// token: hello에 실린 ServiceAccount 토큰을 TokenReview로 검증해 토큰에 묶인 Pod와 hello의 Pod를 맞춥니다.
// 판단(checkPodIdentity, checkTokenPod)과 맞을 때까지 기다리기(awaitIdentity)를 연결 처리(agent.ts)와 떼어 두어 단위 테스트합니다.
import { BlockList, isIP } from "node:net";
import type { PodRef } from "@glasspod/protocol";
import type { ClusterState, PodSummary } from "./cluster.js";
import type { RejectReason } from "./handshake.js";
import type { KubeSource } from "./kube.js";
import { isTokenShaped } from "./token-review.js";
import type {
  TokenIdentity,
  TokenReviewResult,
  TokenReviewer,
} from "./token-review.js";

// 확인 방식입니다. GLASSPOD_AGENT_VERIFY의 값입니다.
export const AGENT_VERIFY_MODES = ["pod-ip", "token", "off"] as const;
export type AgentVerifyMode = (typeof AGENT_VERIFY_MODES)[number];

// 새 Pod의 SDK는 쿠버네티스에 Pod IP가 올라오기 전에 먼저 접속합니다(T25 '사전 확인').
// 맞을 때까지 이 시간 동안 다시 봅니다. SDK가 welcome을 기다리는 10초보다 짧아야 합니다.
export const VERIFY_WAIT_MS = 5_000;
export const VERIFY_POLL_MS = 100;

export type IdentityCheck =
  | { verified: true }
  | {
      verified: false;
      reason: Extract<
        RejectReason,
        | "unknown-pod"
        | "pod-ip-mismatch"
        | "cannot-verify"
        | "token-missing"
        | "token-invalid"
        | "token-pod-mismatch"
      >;
      // 서버 로그에만 남기는 설명입니다. SDK에는 reason만 보냅니다.
      detail: string;
      // 기다리면 결과가 바뀔 수 있는지입니다.
      mayChange: boolean;
    };

// 확인할 hello입니다. token은 hello에서 떼어 낸 값이고 여기서만 쓰입니다(handshake.ts, T30 결정 15).
export interface IdentityRequest {
  pod: PodRef;
  remote: string | undefined;
  token: string | undefined;
}

// 신원 확인기입니다. verify는 확인되거나 기다려도 소용없을 때까지, 길어도 VERIFY_WAIT_MS 동안 판단해 done을 한 번 부릅니다.
// 처음 판단으로 끝나면 그 자리에서 부릅니다(waited는 기다렸는지). 돌려주는 함수는 연결이 먼저 끝났을 때 불러 그만둡니다.
export interface AgentVerifier {
  // 받은 연결의 로그에 남기는 확인 방식입니다.
  readonly method: "pod-ip" | "token";
  verify(
    request: IdentityRequest,
    done: (result: IdentityCheck, waited: boolean) => void,
  ): () => void;
}

// 요청한 값(없으면 undefined)과 쿠버네티스 접속 방식으로 확인 방식을 정합니다(T25 결정 2, 4).
// 클러스터 밖에서는 접속 주소가 Pod IP로 보이지 않으므로 기본으로 끕니다.
export function chooseAgentVerify(
  requested: AgentVerifyMode | undefined,
  source: KubeSource["kind"],
): AgentVerifyMode {
  if (requested === undefined) {
    return source === "in-cluster" ? "pod-ip" : "off";
  }
  // watch 없이 켜면 모든 SDK를 거절하게 됩니다. token은 TokenReview도 쿠버네티스에 부릅니다.
  if (requested !== "off" && source === "disabled") {
    throw new Error(
      `GLASSPOD_AGENT_VERIFY=${requested} needs a kubernetes connection (set GLASSPOD_KUBE_CONTEXT or run in a cluster)`,
    );
  }
  return requested;
}

// 같은 주소인지입니다. IPv4 접속은 ::ffff: 접두어가 붙어 오고, IPv6는 같은 주소를 여러 모양으로 적으므로
// 글자로 비교하지 않습니다. 주소가 아닌 글은 어느 쪽이든 다른 것으로 봅니다.
export function sameAddress(podIp: string, remote: string): boolean {
  const podFamily = isIP(podIp);
  const remoteFamily = isIP(remote);
  if (podFamily === 0 || remoteFamily === 0) {
    return false;
  }
  const list = new BlockList();
  list.addAddress(podIp, podFamily === 4 ? "ipv4" : "ipv6");
  return list.check(remote, remoteFamily === 4 ? "ipv4" : "ipv6");
}

function podAddresses(pod: PodSummary): string[] {
  return pod.ip === undefined ? [] : [pod.ip, ...(pod.otherIps ?? [])];
}

type Refusal = Extract<IdentityCheck, { verified: false }>;

function refused(
  reason: Refusal["reason"],
  detail: string,
  mayChange: boolean,
): Refusal {
  return { verified: false, reason, detail, mayChange };
}

// 판단 순서는 docs/guides/T25.md '판단 순서'입니다.
export function checkPodIdentity(
  claim: PodRef,
  remote: string | undefined,
  cluster: ClusterState,
  namespaces: readonly string[],
): IdentityCheck {
  if (!namespaces.includes(claim.namespace)) {
    return refused("cannot-verify", "namespace is not watched", false);
  }
  if (remote === undefined) {
    return refused("pod-ip-mismatch", "remote address is unknown", false);
  }
  const pod = cluster.pods.get(claim.namespace, claim.name);
  if (pod === undefined) {
    return cluster.isWatchingPods(claim.namespace)
      ? refused("unknown-pod", "no such pod in kubernetes", true)
      : refused("cannot-verify", "pods are not being watched", true);
  }
  // 끝난 Pod에는 실행 중인 SDK가 없고, 그 IP는 다른 Pod가 받을 수 있습니다(결정 7).
  if (pod.phase === "Succeeded" || pod.phase === "Failed") {
    return refused(
      "pod-ip-mismatch",
      `pod has finished (phase ${pod.phase})`,
      false,
    );
  }
  const addresses = podAddresses(pod);
  if (addresses.length === 0) {
    return refused("pod-ip-mismatch", "pod has no IP yet", true);
  }
  if (addresses.some((address) => sameAddress(address, remote))) {
    return { verified: true };
  }
  return refused(
    "pod-ip-mismatch",
    `connected from ${remote}, pod IP is ${addresses.join(",")}`,
    true,
  );
}

// 확인되거나 기다려도 소용없을 때까지, 길어도 waitMs 동안 다시 판단해 done을 한 번 부릅니다.
// 처음 판단으로 끝나면 그 자리에서 부릅니다. waited는 기다렸는지입니다.
// 돌려주는 함수는 연결이 먼저 끝났을 때 불러 기다리기를 그만둡니다. 그 뒤에는 done을 부르지 않습니다.
export function awaitIdentity(
  check: () => IdentityCheck,
  done: (result: IdentityCheck, waited: boolean) => void,
  waitMs = VERIFY_WAIT_MS,
): () => void {
  const first = check();
  if (first.verified || !first.mayChange) {
    done(first, false);
    return () => {};
  }
  let finished = false;
  const cancel = (): void => {
    finished = true;
    clearInterval(poll);
    clearTimeout(deadline);
  };
  const finish = (result: IdentityCheck): void => {
    if (finished) {
      return;
    }
    cancel();
    done(result, true);
  };
  const poll = setInterval(() => {
    const result = check();
    if (result.verified || !result.mayChange) {
      finish(result);
    }
  }, VERIFY_POLL_MS);
  const deadline = setTimeout(() => finish(check()), waitMs);
  return cancel;
}

// 접속 주소를 Pod IP와 대조하는 확인기입니다(T25).
export function podIpVerifier(
  cluster: ClusterState,
  namespaces: readonly string[],
): AgentVerifier {
  return {
    method: "pod-ip",
    verify: (request, done) =>
      awaitIdentity(
        () =>
          checkPodIdentity(request.pod, request.remote, cluster, namespaces),
        done,
      ),
  };
}

// 쿠버네티스를 부르기 전에 하는 값싼 검사입니다(T30 결정 14). 거절할 이유가 없으면 undefined입니다.
export function checkTokenRequest(
  request: IdentityRequest,
  namespaces: readonly string[],
): IdentityCheck | undefined {
  if (!namespaces.includes(request.pod.namespace)) {
    return refused("cannot-verify", "namespace is not watched", false);
  }
  if (request.token === undefined) {
    return refused("token-missing", "hello has no token", false);
  }
  if (!isTokenShaped(request.token)) {
    return refused("token-invalid", "token does not look like a JWT", false);
  }
  return undefined;
}

// TokenReview 결과를 hello의 Pod와 맞춥니다. 토큰이 맞아도 다른 Pod의 것이면 거절합니다.
export function judgeTokenReview(
  result: TokenReviewResult,
  claim: PodRef,
): { identity: TokenIdentity } | Refusal {
  if (result.kind === "unavailable") {
    return refused("cannot-verify", result.detail, false);
  }
  if (result.kind === "invalid") {
    return refused("token-invalid", result.detail, false);
  }
  const { identity } = result;
  if (
    identity.namespace !== claim.namespace ||
    identity.podName !== claim.name
  ) {
    return refused(
      "token-pod-mismatch",
      `token is for pod ${identity.namespace}/${identity.podName}, not ${claim.namespace}/${claim.name}`,
      false,
    );
  }
  return { identity };
}

// 토큰이 가리키는 Pod가 쿠버네티스 watch에 있고 uid가 같은지 봅니다(T30 결정 10, 11).
// 새 Pod가 아직 watch에 오지 않았거나 같은 이름의 옛 Pod가 남아 있는 틈은 기다리면 바뀝니다.
export function checkTokenPod(
  identity: TokenIdentity,
  cluster: ClusterState,
): IdentityCheck {
  const pod = cluster.pods.get(identity.namespace, identity.podName);
  if (pod === undefined) {
    return cluster.isWatchingPods(identity.namespace)
      ? refused("unknown-pod", "no such pod in kubernetes", true)
      : refused("cannot-verify", "pods are not being watched", true);
  }
  if (pod.phase === "Succeeded" || pod.phase === "Failed") {
    return refused(
      "token-pod-mismatch",
      `pod has finished (phase ${pod.phase})`,
      false,
    );
  }
  if (pod.uid !== identity.podUid) {
    return refused(
      "token-pod-mismatch",
      `token is for another pod with the same name (uid ${identity.podUid}, kubernetes has ${pod.uid})`,
      true,
    );
  }
  return { verified: true };
}

interface TokenVerifierOptions {
  review: TokenReviewer;
  cluster: ClusterState;
  namespaces: readonly string[];
  // 신원 확인 전체에 쓰는 시간입니다. TokenReview에 쓴 시간을 뺀 나머지를 Pod가 watch에 오기를 기다리는 데 씁니다.
  waitMs?: number;
}

// 토큰을 TokenReview로 검증하는 확인기입니다(T30). 접속 주소는 보지 않습니다.
export function tokenVerifier(options: TokenVerifierOptions): AgentVerifier {
  const { review, cluster, namespaces } = options;
  const waitMs = options.waitMs ?? VERIFY_WAIT_MS;
  return {
    method: "token",
    verify: (request, done) => {
      const early = checkTokenRequest(request, namespaces);
      if (early !== undefined || request.token === undefined) {
        done(
          early ?? refused("token-missing", "hello has no token", false),
          false,
        );
        return () => {};
      }
      const startedAt = performance.now();
      const controller = new AbortController();
      let cancelled = false;
      let cancelWait: () => void = () => {};
      const cancel = (): void => {
        cancelled = true;
        controller.abort();
        cancelWait();
      };
      // review는 예외를 던지지 않지만, 던져도 확인할 수 없다고 답합니다.
      review(request.token, controller.signal).then(
        (result) => {
          if (cancelled) {
            return;
          }
          const judged = judgeTokenReview(result, request.pod);
          if (!("identity" in judged)) {
            done(judged, true);
            return;
          }
          const left = Math.max(0, waitMs - (performance.now() - startedAt));
          cancelWait = awaitIdentity(
            () => checkTokenPod(judged.identity, cluster),
            (check) => done(check, true),
            left,
          );
        },
        () => {
          if (!cancelled) {
            done(refused("cannot-verify", "token review failed", false), true);
          }
        },
      );
      return cancel;
    },
  };
}
