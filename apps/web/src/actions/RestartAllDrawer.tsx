// 전체 재시작 서랍입니다(docs/guides/T29.md 결정 19, '서랍 문장'). 서랍을 연 때의 Deployment uid로 실행합니다.
// 영향과 경고는 지금 목록으로 계산하고, 실행을 누른 뒤에는 그때의 Deployment와 목록으로 고정합니다.
import type { DeploymentItem, PodItem, PodRef } from "@glasspod/protocol";
import { useState } from "react";
import { runAction } from "../api/actions.js";
import { HexagonIcon, RestartAllIcon } from "../ui/icons.js";
import {
  PAUSED_REASON,
  restartAllText,
  rolloutImpact,
} from "../view/rolloutText.js";
import { ActionDrawer } from "./ActionDrawer.js";
import type { DrawerPhase } from "./ActionDrawer.js";
import {
  RolloutImpactRows,
  TARGET_CHANGED,
  deploymentFacts,
} from "./RolloutParts.js";

export function RestartAllDrawer({
  target,
  deployment,
  pods,
  onClose,
}: {
  target: PodRef;
  // 지금 목록의 이 Deployment입니다. 지워져 목록에서 빠지면 undefined입니다.
  deployment: DeploymentItem | undefined;
  pods: readonly PodItem[];
  onClose: () => void;
}) {
  // 서랍을 연 때의 Deployment입니다. 이 uid로 실행합니다.
  const [opened] = useState(deployment);
  const [phase, setPhase] = useState<DrawerPhase>({ kind: "ready" });
  const [frozen, setFrozen] = useState<
    { deployment: DeploymentItem; pods: readonly PodItem[] } | undefined
  >(undefined);
  const locked = phase.kind === "running" || phase.kind === "succeeded";
  const shown =
    (locked ? frozen?.deployment : undefined) ?? deployment ?? opened;
  const shownPods = (locked ? frozen?.pods : undefined) ?? pods;
  const text =
    shown === undefined ? undefined : restartAllText(shown, shownPods);

  const blocked = locked
    ? undefined
    : opened === undefined ||
        deployment === undefined ||
        deployment.uid !== opened.uid
      ? TARGET_CHANGED
      : deployment.paused
        ? PAUSED_REASON
        : undefined;

  const run = () => {
    if (opened === undefined || deployment === undefined) {
      return;
    }
    setFrozen({ deployment, pods });
    setPhase({ kind: "running" });
    void runAction({
      action: "restart-deployment",
      target: { namespace: target.namespace, name: target.name },
      expectedUid: opened.uid,
    }).then((result) => {
      setPhase(
        result.ok
          ? { kind: "succeeded", item: result.data.action }
          : {
              kind: "failed",
              status: result.status,
              error: result.error,
              detail: result.detail,
            },
      );
    });
  };

  return (
    <ActionDrawer
      title="전체 재시작"
      icon={<RestartAllIcon className="size-4" />}
      targetName={target.name}
      targetKind="deployment"
      targetIcon={<HexagonIcon className="size-4" />}
      status={undefined}
      facts={deploymentFacts(target.namespace, shown)}
      steps={text?.steps ?? []}
      impactTitle="지금 이 Deployment의 Pod"
      impact={
        <RolloutImpactRows
          impact={
            shown === undefined ? undefined : rolloutImpact(shown, shownPods)
          }
        />
      }
      warnings={text?.warnings ?? []}
      notice={text?.notice ?? ""}
      confirmLabel="전체 재시작"
      blocked={blocked}
      phase={phase}
      onConfirm={run}
      onClose={onClose}
    />
  );
}
