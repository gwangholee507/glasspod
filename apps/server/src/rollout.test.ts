import { describe, expect, it } from "vitest";
import type {
  KubeDeploymentObject,
  KubeRevisionObject,
} from "./kube-actions.js";
import {
  diffTemplates,
  parseDeploymentObject,
  parseReplicaSetList,
  planRollback,
  restartPatch,
} from "./rollout.js";

function template(
  image: string,
  options: {
    hash?: string;
    env?: { name: string; value: string }[];
    annotations?: Record<string, string>;
  } = {},
) {
  return {
    metadata: {
      creationTimestamp: null,
      labels: {
        app: "orders",
        ...(options.hash === undefined
          ? {}
          : { "pod-template-hash": options.hash }),
      },
      ...(options.annotations === undefined
        ? {}
        : { annotations: options.annotations }),
    },
    spec: {
      containers: [
        {
          name: "app",
          image,
          ...(options.env === undefined ? {} : { env: options.env }),
        },
      ],
    },
  };
}

function deployment(
  overrides: Partial<KubeDeploymentObject> = {},
): KubeDeploymentObject {
  return {
    uid: "dep",
    generation: 7,
    observedGeneration: 7,
    paused: false,
    annotations: {
      "deployment.kubernetes.io/revision": "10",
      "kubectl.kubernetes.io/last-applied-configuration": "{}",
      "kubernetes.io/change-cause": "bad",
    },
    template: template("orders:bad", {
      env: [{ name: "PORT", value: "abc" }],
    }),
    ...overrides,
  };
}

function revision(
  number: number | undefined,
  overrides: Partial<KubeRevisionObject> = {},
): KubeRevisionObject {
  return {
    name: `orders-${number}`,
    uid: `rs-${number}`,
    owner: "dep",
    revision: number,
    createdAt: undefined,
    annotations: {
      "deployment.kubernetes.io/revision": String(number),
      "deployment.kubernetes.io/desired-replicas": "3",
      "kubernetes.io/change-cause": `release ${number}`,
    },
    template: template(`orders:${number}`, { hash: `h${number}` }),
    ...overrides,
  };
}

describe("restartPatch", () => {
  it("adds the kubectl restart annotation with the uid precondition", () => {
    expect(restartPatch("dep", Date.UTC(2026, 11, 5, 1, 2, 3))).toEqual({
      metadata: { uid: "dep" },
      spec: {
        template: {
          metadata: {
            annotations: {
              "kubectl.kubernetes.io/restartedAt": "2026-12-05T01:02:03.000Z",
            },
          },
        },
      },
    });
  });
});

describe("parsing kubernetes json", () => {
  const raw = {
    metadata: {
      uid: "dep",
      generation: 3,
      annotations: { "deployment.kubernetes.io/revision": "2" },
    },
    spec: { template: { spec: { someNewField: { keep: true } } } },
    status: { observedGeneration: 2 },
  };

  it("keeps the template as it came, with fields the client does not know", () => {
    expect(parseDeploymentObject(raw)).toEqual({
      uid: "dep",
      generation: 3,
      observedGeneration: 2,
      paused: false,
      annotations: { "deployment.kubernetes.io/revision": "2" },
      template: { spec: { someNewField: { keep: true } } },
    });
  });

  it("reads the owner, revision and age of replicasets", () => {
    const [item] = parseReplicaSetList({
      items: [
        {
          metadata: {
            name: "orders-a",
            uid: "rs",
            creationTimestamp: "2026-12-05T00:00:00Z",
            annotations: { "deployment.kubernetes.io/revision": "4" },
            ownerReferences: [
              { kind: "Deployment", uid: "dep", controller: true },
            ],
          },
          spec: { template: {} },
        },
      ],
    });
    expect(item).toMatchObject({
      name: "orders-a",
      uid: "rs",
      owner: "dep",
      revision: 4,
      createdAt: Date.UTC(2026, 11, 5),
    });
  });

  it("rejects answers that are not the objects", () => {
    expect(() => parseDeploymentObject({ kind: "Status" })).toThrow();
    expect(() => parseReplicaSetList({ kind: "Status" })).toThrow();
  });
});

describe("planRollback", () => {
  it("replaces the template with the second newest revision of this deployment", () => {
    const planned = planRollback(deployment(), [
      revision(8),
      revision(10, {
        template: template("orders:bad", {
          hash: "h10",
          env: [{ name: "PORT", value: "abc" }],
        }),
      }),
      revision(9, { createdAt: 5 }),
      // 다른 Deployment의 것과 revision이 없는 것은 보지 않습니다.
      revision(11, { owner: "other" }),
      revision(undefined),
    ]);
    if (!planned.ok) {
      throw new Error(planned.detail);
    }
    expect(planned.plan).toMatchObject({
      fromRevision: 10,
      toRevision: 9,
      replicaSet: { name: "orders-9", uid: "rs-9", createdAt: 5 },
    });
    expect(planned.operations).toEqual([
      { op: "test", path: "/metadata/uid", value: "dep" },
      { op: "test", path: "/metadata/generation", value: 7 },
      { op: "replace", path: "/spec/template", value: template("orders:9") },
      {
        op: "add",
        path: "/metadata/annotations",
        value: {
          "kubernetes.io/change-cause": "release 9",
          "deployment.kubernetes.io/revision": "10",
          "kubectl.kubernetes.io/last-applied-configuration": "{}",
        },
      },
    ]);
  });

  it.each([
    ["paused", deployment({ paused: true }), [revision(9)], "target-paused"],
    [
      "not yet processed",
      deployment({ observedGeneration: 6 }),
      [revision(10), revision(9)],
      "target-changed",
    ],
    ["only one revision", deployment(), [revision(10)], "no-previous-revision"],
    [
      "the same template",
      deployment({ template: template("orders:9") }),
      [revision(10), revision(9)],
      "no-previous-revision",
    ],
  ])("refuses when %s", (_label, current, replicaSets, error) => {
    expect(planRollback(current, replicaSets)).toMatchObject({
      ok: false,
      error,
    });
  });
});

describe("diffTemplates", () => {
  it("shows image values and only the names of everything else", () => {
    const current = template("orders:bad", {
      env: [
        { name: "PORT", value: "secret-now" },
        { name: "MODE", value: "same" },
      ],
      annotations: { "kubectl.kubernetes.io/restartedAt": "now" },
    });
    const target = {
      ...template("orders:good", {
        hash: "h",
        env: [
          { name: "MODE", value: "same" },
          { name: "TOKEN", value: "secret-before" },
        ],
      }),
    };
    Object.assign(target.spec, { terminationGracePeriodSeconds: 5 });
    const changes = diffTemplates(current, target);
    expect(changes).toEqual([
      {
        field: "annotation",
        key: "kubectl.kubernetes.io/restartedAt",
        change: "removed",
      },
      {
        container: "app",
        field: "image",
        change: "changed",
        from: "orders:bad",
        to: "orders:good",
      },
      { container: "app", field: "env", key: "PORT", change: "removed" },
      { container: "app", field: "env", key: "TOKEN", change: "added" },
      { field: "terminationGracePeriodSeconds", change: "added" },
    ]);
    expect(JSON.stringify(changes)).not.toContain("secret");
  });

  it("names containers that appear and reports an unnamed difference", () => {
    const one = { spec: { containers: [{ name: "a" }, { name: "b" }] } };
    const swapped = { spec: { containers: [{ name: "b" }, { name: "a" }] } };
    expect(diffTemplates(one, swapped)).toEqual([
      { field: "template", change: "changed" },
    ]);
    expect(
      diffTemplates(one, { spec: { containers: [{ name: "a" }] } }),
    ).toEqual([{ container: "b", field: "container", change: "removed" }]);
  });
});
