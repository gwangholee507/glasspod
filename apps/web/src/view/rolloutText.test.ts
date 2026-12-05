import type { DeploymentItem, PodItem, RollbackPlan } from "@glasspod/protocol";
import { describe, expect, it } from "vitest";
import {
  PAUSED_REASON,
  changeRow,
  onlyRestartAnnotation,
  restartAllBlockReason,
  restartAllText,
  rollbackBlockReason,
  rollbackText,
  rolloutImpact,
} from "./rolloutText.js";

const deployment: DeploymentItem = {
  namespace: "shop",
  name: "orders",
  uid: "dep",
  desired: 3,
  ready: 3,
  available: 3,
  revision: 7,
  previousRevision: 6,
};

function pod(name: string, kube: Partial<PodItem["kube"]> = {}): PodItem {
  return {
    pod: { namespace: "shop", name },
    deployment: "orders",
    status: "ok",
    severity: "none",
    since: 1,
    kube: {
      uid: `uid-${name}`,
      phase: "Running",
      ready: true,
      terminating: false,
      restarts: 0,
      ...kube,
    },
    metrics: {},
  };
}

// 격리되어 Deployment에서 빠진 Pod입니다.
const isolated: PodItem = {
  ...pod("orders-x", {
    isolation: { at: 1, labels: {}, deployment: "orders" },
  }),
};
delete isolated.deployment;

const plan: RollbackPlan = {
  fromRevision: 7,
  toRevision: 6,
  replicaSet: { name: "orders-6f", uid: "rs-6" },
  changes: [
    {
      container: "app",
      field: "image",
      change: "changed",
      from: "orders:bad",
      to: "orders:good",
    },
  ],
};

const restartOnly: RollbackPlan["changes"] = [
  {
    field: "annotation",
    key: "kubectl.kubernetes.io/restartedAt",
    change: "removed",
  },
];

describe("rollout buttons", () => {
  it("explains why a button is off", () => {
    expect(restartAllBlockReason(deployment, undefined)).toContain("받는 중");
    expect(restartAllBlockReason(deployment, [])).toContain("조치가 꺼져");
    expect(restartAllBlockReason(deployment, ["shop"])).toBeUndefined();
    expect(
      restartAllBlockReason({ ...deployment, paused: true }, ["shop"]),
    ).toBe(PAUSED_REASON);
    expect(rollbackBlockReason(deployment, ["shop"])).toBeUndefined();
    const first = { ...deployment };
    delete first.previousRevision;
    expect(restartAllBlockReason(first, ["shop"])).toBeUndefined();
    expect(rollbackBlockReason(first, ["shop"])).toBe(
      "되돌릴 이전 revision이 없습니다.",
    );
  });
});

describe("rolloutImpact", () => {
  it("counts the pods of the deployment and the isolated ones apart", () => {
    const impact = rolloutImpact(deployment, [
      pod("orders-b"),
      pod("orders-a"),
      pod("orders-c", { terminating: true }),
      isolated,
      { ...pod("pay-a"), deployment: "pay" },
    ]);
    expect(impact.pods.map((row) => row.pod.name)).toEqual([
      "orders-a",
      "orders-b",
    ]);
    expect(impact.added).toBe(3);
    expect(impact.isolated).toBe(1);
  });
});

describe("restartAllText", () => {
  it("describes a rolling replacement", () => {
    const text = restartAllText(deployment, [pod("orders-a"), isolated]);
    expect(text.steps).toEqual([
      "Deployment orders의 Pod 템플릿에 재시작 시각 주석을 넣습니다(kubectl rollout restart와 같은 방식).",
      "새 ReplicaSet이 새 Pod를 만들고, 준비되는 만큼 지금 Pod를 지웁니다.",
      "지운 Pod는 Pod 목록의 '종료됨'에 30분 남아 기록을 볼 수 있습니다.",
      "격리된 Pod 1개는 Deployment가 관리하지 않아 바뀌지 않고 그대로 남습니다.",
    ]);
    expect(text.warnings).toEqual([]);
  });

  it("warns about a rollout in progress and Recreate, and handles zero replicas", () => {
    const busy = restartAllText(
      { ...deployment, rolling: true, recreate: true },
      [],
    );
    expect(busy.steps[1]).toBe(
      "지금 Pod를 모두 지운 뒤 새 ReplicaSet이 새 Pod를 만듭니다.",
    );
    expect(busy.warnings).toEqual([
      "지금 롤아웃이 진행 중입니다. 실행하면 그 위에 새 롤아웃을 시작합니다.",
      "배포 방식이 Recreate라 새 Pod가 준비될 때까지 트래픽을 받을 Pod가 없습니다.",
    ]);
    const empty = restartAllText(
      { ...deployment, desired: 0, recreate: true },
      [],
    );
    expect(empty.steps).toHaveLength(2);
    expect(empty.steps[1]).toContain("replica가 0개라");
    expect(empty.warnings).toEqual([]);
  });
});

describe("rollbackText", () => {
  it("waits for the preview", () => {
    expect(rollbackText(deployment, [], undefined).steps).toEqual([
      "서버에서 되돌릴 revision을 확인하는 중입니다.",
    ]);
  });

  it("names the revision and replicaset it goes back to", () => {
    const text = rollbackText({ ...deployment, rolling: true }, [], plan);
    expect(text.steps).toEqual([
      "Deployment orders의 Pod 템플릿을 revision 6(ReplicaSet orders-6f)의 것으로 되돌립니다.",
      "ReplicaSet orders-6f이 Pod를 만들고, 준비되는 만큼 지금 Pod를 지웁니다.",
      "되돌린 템플릿은 새 revision 번호를 받습니다. 한 번 더 롤백하면 지금 버전(revision 7)으로 돌아옵니다.",
    ]);
    expect(text.warnings).toEqual([
      "지금 롤아웃이 진행 중입니다. 실행하면 진행 중인 배포를 두고 이전 템플릿으로 되돌립니다.",
    ]);
  });

  it("keeps the pods the previous replicaset still has", () => {
    // 멈춘 롤아웃: 이전 ReplicaSet의 Pod가 남아 있고 새 버전 하나가 죽고 있습니다.
    const pods = [
      pod("orders-6f-a", { replicaSet: "orders-6f" }),
      pod("orders-6f-b", { replicaSet: "orders-6f" }),
      pod("orders-7b-c", { replicaSet: "orders-7b", ready: false }),
    ];
    const impact = rolloutImpact(deployment, pods, "orders-6f");
    expect([impact.kept, impact.added]).toEqual([2, 1]);
    expect(impact.pods.map((row) => row.note === "그대로 남음")).toEqual([
      true,
      true,
      false,
    ]);
    const busy = {
      ...deployment,
      rolling: true as const,
      recreate: true as const,
    };
    const text = rollbackText(busy, pods, plan);
    expect(text.steps[1]).toBe(
      "ReplicaSet orders-6f에 이미 있는 Pod 2개는 그대로 두고, 1개를 더 만들면서 다른 Pod를 지웁니다.",
    );
    expect(text.warnings).toHaveLength(1);
    expect(rollbackText({ ...busy, desired: 2 }, pods, plan).steps[1]).toBe(
      "ReplicaSet orders-6f에 이미 있는 Pod 2개는 그대로 두고, 다른 Pod를 지웁니다.",
    );
  });

  it("warns when only the restart annotation would change", () => {
    expect(onlyRestartAnnotation(restartOnly)).toBe(true);
    expect(onlyRestartAnnotation([...restartOnly, ...plan.changes])).toBe(
      false,
    );
    expect(
      rollbackText(deployment, [], { ...plan, changes: restartOnly }).warnings,
    ).toEqual([
      "바뀌는 것은 재시작 시각 주석뿐입니다. 이미지와 설정은 같고 Pod만 다시 만듭니다.",
    ]);
  });
});

describe("changeRow", () => {
  it("shows image values and names the rest", () => {
    expect(changeRow(plan.changes[0]!)).toEqual({
      key: "app/image/",
      label: "컨테이너 app 이미지",
      change: "바뀜",
      from: "orders:bad",
      to: "orders:good",
    });
    expect(
      changeRow({
        container: "app",
        field: "env",
        key: "PORT",
        change: "removed",
      }),
    ).toEqual({
      key: "app/env/PORT",
      label: "컨테이너 app 환경변수",
      name: "PORT",
      change: "없어짐",
    });
    expect(
      [
        { field: "container", container: "side", change: "added" as const },
        { field: "resources", container: "app", change: "changed" as const },
        { field: "label", key: "tier", change: "added" as const },
        { field: "volumes", change: "changed" as const },
        { field: "template", change: "changed" as const },
      ].map((change) => {
        const row = changeRow(change);
        return [row.label, row.name, row.change];
      }),
    ).toEqual([
      ["컨테이너", "side", "생김"],
      ["컨테이너 app 설정", "resources", "바뀜"],
      ["Pod 라벨", "tier", "생김"],
      ["Pod 설정", "volumes", "바뀜"],
      ["Pod 템플릿", undefined, "바뀜"],
    ]);
  });
});
