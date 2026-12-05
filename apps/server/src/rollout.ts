// 전체 재시작과 롤백의 순수 함수입니다(docs/guides/T29.md 결정 6~10, 16).
// kubectl rollout restart·undo(v1.34.1)와 같은 방식입니다. Pod 템플릿은 쿠버네티스가 준 JSON 그대로 다룹니다(결정 9).
import { isDeepStrictEqual } from "node:util";
import type { RollbackChange, RollbackPlan } from "@glasspod/protocol";
import type {
  KubeDeploymentObject,
  KubeRevisionObject,
} from "./kube-actions.js";

export type JsonObject = Record<string, unknown>;

export const RESTARTED_AT_ANNOTATION = "kubectl.kubernetes.io/restartedAt";
// ReplicaSet의 템플릿에만 있는 라벨입니다. Deployment의 템플릿에는 넣지 않습니다.
export const TEMPLATE_HASH_LABEL = "pod-template-hash";
export const REVISION_ANNOTATION = "deployment.kubernetes.io/revision";
// 롤백해도 지금 Deployment의 값을 남기는 주석입니다(kubectl의 annotationsToSkip). 나머지는 이전 ReplicaSet의 것입니다.
export const KEPT_ANNOTATIONS: readonly string[] = [
  "kubectl.kubernetes.io/last-applied-configuration",
  REVISION_ANNOTATION,
  "deployment.kubernetes.io/revision-history",
  "deployment.kubernetes.io/desired-replicas",
  "deployment.kubernetes.io/max-replicas",
  "deprecated.deployment.rollback.to",
];

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// value[key]가 객체가 아니면 빈 객체입니다.
function objectAt(value: unknown, key: string): JsonObject {
  const inner = isObject(value) ? value[key] : undefined;
  return isObject(inner) ? inner : {};
}

function stringMap(value: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(isObject(value) ? value : {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function integer(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) ? value : 0;
}

// metadata.uid와 spec.template이 없으면 쿠버네티스의 답이 아닙니다.
function required(value: unknown): { metadata: JsonObject; spec: JsonObject } {
  const metadata = objectAt(value, "metadata");
  const spec = objectAt(value, "spec");
  if (typeof metadata["uid"] !== "string" || !isObject(spec["template"])) {
    throw new Error("unexpected object from kubernetes (no uid or template)");
  }
  return { metadata, spec };
}

export function parseDeploymentObject(value: unknown): KubeDeploymentObject {
  const { metadata, spec } = required(value);
  return {
    uid: String(metadata["uid"]),
    generation: integer(metadata["generation"]),
    observedGeneration: integer(
      objectAt(value, "status")["observedGeneration"],
    ),
    paused: spec["paused"] === true,
    annotations: stringMap(metadata["annotations"]),
    template: objectAt(spec, "template"),
  };
}

function controllerUid(metadata: JsonObject): string | undefined {
  const owners = metadata["ownerReferences"];
  const owner = (Array.isArray(owners) ? owners : []).find(
    (reference) =>
      isObject(reference) &&
      reference["controller"] === true &&
      reference["kind"] === "Deployment",
  );
  return isObject(owner) && typeof owner["uid"] === "string"
    ? owner["uid"]
    : undefined;
}

// 양의 정수로 읽히지 않으면 undefined입니다.
export function parseRevision(value: string | undefined): number | undefined {
  return value !== undefined && /^[1-9]\d*$/.test(value)
    ? Number(value)
    : undefined;
}

// ReplicaSet list의 답입니다.
export function parseReplicaSetList(value: unknown): KubeRevisionObject[] {
  const items = isObject(value) ? value["items"] : undefined;
  if (!Array.isArray(items)) {
    throw new Error("unexpected list from kubernetes (no items)");
  }
  return items.map((item) => {
    const { metadata, spec } = required(item);
    const annotations = stringMap(metadata["annotations"]);
    const createdAt = Date.parse(String(metadata["creationTimestamp"]));
    return {
      name: String(metadata["name"] ?? ""),
      uid: String(metadata["uid"]),
      owner: controllerUid(metadata),
      revision: parseRevision(annotations[REVISION_ANNOTATION]),
      createdAt: Number.isNaN(createdAt) ? undefined : createdAt,
      annotations,
      template: objectAt(spec, "template"),
    };
  });
}

// 전체 재시작의 merge patch입니다(결정 6). metadata.uid는 precondition이라 같은 이름의 새 Deployment면
// 쿠버네티스가 422로 거부합니다. resourceVersion은 넣지 않습니다.
export function restartPatch(uid: string, at: number): object {
  return {
    metadata: { uid },
    spec: {
      template: {
        metadata: {
          annotations: {
            [RESTARTED_AT_ANNOTATION]: new Date(at).toISOString(),
          },
        },
      },
    },
  };
}

// 비교할 때 null과 undefined인 칸은 없는 것으로 봅니다(creationTimestamp: null 등).
function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutNulls);
  }
  if (!isObject(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, inner]) => inner !== null && inner !== undefined)
      .map(([key, inner]) => [key, withoutNulls(inner)]),
  );
}

function sameValue(a: unknown, b: unknown): boolean {
  return isDeepStrictEqual(withoutNulls(a), withoutNulls(b));
}

export function withoutHashLabel(template: JsonObject): JsonObject {
  const copy = structuredClone(template);
  delete objectAt(objectAt(copy, "metadata"), "labels")[TEMPLATE_HASH_LABEL];
  return copy;
}

// 되돌리면 생기는 일입니다. 지금 없으면 더해지고, 되돌릴 쪽에 없으면 없어집니다.
function changeKind(
  current: unknown,
  target: unknown,
): RollbackChange["change"] {
  if (current === undefined || current === null) {
    return "added";
  }
  return target === undefined || target === null ? "removed" : "changed";
}

function unionKeys(a: JsonObject, b: JsonObject): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
}

// 키마다 다른 것입니다. 값은 담지 않습니다.
function keyChanges(
  field: string,
  current: JsonObject,
  target: JsonObject,
): RollbackChange[] {
  return unionKeys(current, target)
    .filter((key) => !sameValue(current[key], target[key]))
    .map((key) => ({
      field,
      key,
      change: changeKind(current[key], target[key]),
    }));
}

// name이 있는 목록(containers, env)을 이름으로 찾게 바꿉니다.
function byName(value: unknown): JsonObject {
  return Object.fromEntries(
    (Array.isArray(value) ? value : [])
      .filter(isObject)
      .map((item) => [String(item["name"]), item]),
  );
}

function containerChanges(current: unknown, target: unknown): RollbackChange[] {
  const before = byName(current);
  const after = byName(target);
  const changes: RollbackChange[] = [];
  for (const name of unionKeys(before, after)) {
    const a = before[name];
    const b = after[name];
    if (!isObject(a) || !isObject(b)) {
      changes.push({
        container: name,
        field: "container",
        change: changeKind(a, b),
      });
      continue;
    }
    if (a["image"] !== b["image"]) {
      changes.push({
        container: name,
        field: "image",
        change: "changed",
        from: String(a["image"] ?? ""),
        to: String(b["image"] ?? ""),
      });
    }
    changes.push(
      ...keyChanges("env", byName(a["env"]), byName(b["env"])).map(
        (change) => ({
          container: name,
          ...change,
        }),
      ),
    );
    for (const key of unionKeys(a, b)) {
      if (key !== "image" && key !== "env" && !sameValue(a[key], b[key])) {
        changes.push({
          container: name,
          field: key,
          change: changeKind(a[key], b[key]),
        });
      }
    }
  }
  return changes;
}

const CONTAINER_LISTS = ["initContainers", "containers"];

// 지금 템플릿에서 되돌릴 템플릿으로 가면 바뀌는 것입니다(결정 16). 이미지만 값을 담고 나머지는 이름만 담습니다.
export function diffTemplates(
  current: JsonObject,
  target: JsonObject,
): RollbackChange[] {
  const before = withoutHashLabel(current);
  const after = withoutHashLabel(target);
  const changes: RollbackChange[] = [];
  for (const [field, key] of [
    ["label", "labels"],
    ["annotation", "annotations"],
  ] as const) {
    changes.push(
      ...keyChanges(
        field,
        objectAt(objectAt(before, "metadata"), key),
        objectAt(objectAt(after, "metadata"), key),
      ),
    );
  }
  const beforeSpec = objectAt(before, "spec");
  const afterSpec = objectAt(after, "spec");
  for (const list of CONTAINER_LISTS) {
    changes.push(...containerChanges(beforeSpec[list], afterSpec[list]));
  }
  for (const key of unionKeys(beforeSpec, afterSpec)) {
    if (
      !CONTAINER_LISTS.includes(key) &&
      !sameValue(beforeSpec[key], afterSpec[key])
    ) {
      changes.push({
        field: key,
        change: changeKind(beforeSpec[key], afterSpec[key]),
      });
    }
  }
  // 위에서 이름 붙이지 못한 차이(순서 등)가 있으면 바뀐다는 것만 알립니다.
  if (changes.length === 0 && !sameValue(before, after)) {
    changes.push({ field: "template", change: "changed" });
  }
  return changes;
}

export type RollbackRefusal =
  "target-paused" | "target-changed" | "no-previous-revision";

export type RollbackPlanResult =
  | { ok: true; plan: RollbackPlan; operations: object[] }
  | { ok: false; error: RollbackRefusal; detail: string };

// 롤백의 JSON Patch입니다(결정 7). 앞의 test 둘은 uid와 spec이 읽은 뒤로 그대로일 때만 바꾸게 합니다.
// merge patch는 라벨·주석 map을 합쳐 지금 것이 남으므로 템플릿을 통째로 바꿉니다.
function rollbackOperations(
  deployment: KubeDeploymentObject,
  template: JsonObject,
  revisionAnnotations: Readonly<Record<string, string>>,
): object[] {
  const annotations = Object.fromEntries([
    ...Object.entries(revisionAnnotations).filter(
      ([key]) => !KEPT_ANNOTATIONS.includes(key),
    ),
    ...Object.entries(deployment.annotations).filter(([key]) =>
      KEPT_ANNOTATIONS.includes(key),
    ),
  ]);
  return [
    { op: "test", path: "/metadata/uid", value: deployment.uid },
    { op: "test", path: "/metadata/generation", value: deployment.generation },
    { op: "replace", path: "/spec/template", value: template },
    { op: "add", path: "/metadata/annotations", value: annotations },
  ];
}

// 바로 이전 revision으로 되돌리는 계획입니다(결정 7, 8). replicaSets는 namespace의 전부여도 됩니다.
export function planRollback(
  deployment: KubeDeploymentObject,
  replicaSets: readonly KubeRevisionObject[],
): RollbackPlanResult {
  const refuse = (
    error: RollbackRefusal,
    detail: string,
  ): RollbackPlanResult => ({ ok: false, error, detail });
  if (deployment.paused) {
    return refuse("target-paused", "deployment rollout is paused");
  }
  if (deployment.observedGeneration < deployment.generation) {
    return refuse(
      "target-changed",
      "the deployment controller has not processed the latest change yet",
    );
  }
  const owned = replicaSets
    .flatMap((replicaSet) =>
      replicaSet.owner === deployment.uid && replicaSet.revision !== undefined
        ? [{ ...replicaSet, revision: replicaSet.revision }]
        : [],
    )
    .sort((a, b) => b.revision - a.revision);
  const [current, previous] = owned;
  if (current === undefined || previous === undefined) {
    return refuse("no-previous-revision", "no previous revision in history");
  }
  const template = withoutHashLabel(previous.template);
  const changes = diffTemplates(deployment.template, template);
  if (changes.length === 0) {
    return refuse(
      "no-previous-revision",
      `the template of revision ${previous.revision} is the same as the current one`,
    );
  }
  return {
    ok: true,
    plan: {
      fromRevision: current.revision,
      toRevision: previous.revision,
      replicaSet: {
        name: previous.name,
        uid: previous.uid,
        ...(previous.createdAt === undefined
          ? {}
          : { createdAt: previous.createdAt }),
      },
      changes,
    },
    operations: rollbackOperations(deployment, template, previous.annotations),
  };
}
