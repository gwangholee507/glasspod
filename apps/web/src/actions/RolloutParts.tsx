// 전체 재시작·롤백 서랍이 함께 쓰는 조각입니다(docs/guides/T29.md 결정 19).
import type { DeploymentItem } from "@glasspod/protocol";
import type { RolloutImpact } from "../view/rolloutText.js";
import { ImpactRows } from "./ActionParts.js";

export const TARGET_CHANGED =
  "대상이 바뀌었습니다. 서랍을 닫고 목록을 다시 봅니다.";

// 대상 카드 아랫줄입니다.
export function deploymentFacts(
  namespace: string,
  deployment: DeploymentItem | undefined,
): string[] {
  return [
    namespace,
    ...(deployment === undefined
      ? []
      : [
          `replica ${deployment.desired} · 준비 ${deployment.ready}`,
          ...(deployment.revision === undefined
            ? []
            : [`지금 revision ${deployment.revision}`]),
        ]),
  ];
}

// 지금 이 Deployment의 Pod와 새로 만들 Pod 줄입니다.
export function RolloutImpactRows({
  impact,
}: {
  impact: RolloutImpact | undefined;
}) {
  return (
    <ImpactRows
      rows={impact?.pods ?? []}
      extra={
        impact === undefined || impact.added === 0
          ? undefined
          : {
              status: "starting",
              label: `새 Pod ${impact.added}개`,
              note: "ReplicaSet이 만듭니다",
            }
      }
      empty="이 Deployment에 Pod가 없습니다."
    />
  );
}
