// SDK 신원 확인입니다(design.md 9장, docs/guides/T25.md). hello가 말한 Pod의 쿠버네티스 IP와 실제 접속 IP를 대조합니다.
// 판단(checkPodIdentity)과 맞을 때까지 기다리기(awaitIdentity)를 연결 처리(agent.ts)와 떼어 두어 단위 테스트합니다.
import { BlockList, isIP } from "node:net";
import type { PodRef } from "@glasspod/protocol";
import type { ClusterState, PodSummary } from "./cluster.js";
import type { RejectReason } from "./handshake.js";
import type { KubeSource } from "./kube.js";

// 확인 방식입니다. GLASSPOD_AGENT_VERIFY의 값입니다.
export const AGENT_VERIFY_MODES = ["pod-ip", "off"] as const;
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
        "unknown-pod" | "pod-ip-mismatch" | "cannot-verify"
      >;
      // 서버 로그에만 남기는 설명입니다. SDK에는 reason만 보냅니다.
      detail: string;
      // 기다리면 결과가 바뀔 수 있는지입니다.
      mayChange: boolean;
    };

// hello가 말한 Pod와 접속 주소를 받아 판단하는 함수입니다.
export type AgentVerifier = (
  pod: PodRef,
  remote: string | undefined,
) => IdentityCheck;

// 요청한 값(없으면 undefined)과 쿠버네티스 접속 방식으로 확인 방식을 정합니다(T25 결정 2, 4).
// 클러스터 밖에서는 접속 주소가 Pod IP로 보이지 않으므로 기본으로 끕니다.
export function chooseAgentVerify(
  requested: AgentVerifyMode | undefined,
  source: KubeSource["kind"],
): AgentVerifyMode {
  if (requested === undefined) {
    return source === "in-cluster" ? "pod-ip" : "off";
  }
  // watch 없이 켜면 모든 SDK를 거절하게 됩니다.
  if (requested === "pod-ip" && source === "disabled") {
    throw new Error(
      "GLASSPOD_AGENT_VERIFY=pod-ip needs a kubernetes connection (set GLASSPOD_KUBE_CONTEXT or run in a cluster)",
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

function refused(
  reason: Extract<IdentityCheck, { verified: false }>["reason"],
  detail: string,
  mayChange: boolean,
): IdentityCheck {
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

// 확인되거나 기다려도 소용없을 때까지, 길어도 VERIFY_WAIT_MS 동안 다시 판단해 done을 한 번 부릅니다.
// 처음 판단으로 끝나면 그 자리에서 부릅니다. waited는 기다렸는지입니다.
// 돌려주는 함수는 연결이 먼저 끝났을 때 불러 기다리기를 그만둡니다. 그 뒤에는 done을 부르지 않습니다.
export function awaitIdentity(
  check: () => IdentityCheck,
  done: (result: IdentityCheck, waited: boolean) => void,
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
  const deadline = setTimeout(() => finish(check()), VERIFY_WAIT_MS);
  return cancel;
}
