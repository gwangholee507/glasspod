// 조치가 부르는 쿠버네티스 API입니다(docs/guides/T21.md 결정 8, 9, docs/guides/T23.md 결정 8, docs/guides/T24.md 결정 7,
// docs/guides/T29.md 결정 6, 7, 9).
// 조치를 더할 때 여기에 메서드를 더합니다.
// 서버의 ServiceAccount(클러스터 안) 또는 GLASSPOD_KUBE_CONTEXT의 kubeconfig로 부릅니다. watch와 같은 연결입니다.
import {
  AppsV1Api,
  CoreV1Api,
  Observable,
  PatchStrategy,
  ResponseContext,
  SelfDecodingBody,
  setHeaderOptions,
} from "@kubernetes/client-node";
import type {
  ConfigurationOptions,
  ObservableMiddleware,
  V1ObjectMeta,
} from "@kubernetes/client-node";
import type { PodRef } from "@glasspod/protocol";
import { readIsolation } from "./isolation.js";
import type { KubeConnection } from "./kube.js";
import { parseDeploymentObject, parseReplicaSetList } from "./rollout.js";
import type { JsonObject } from "./rollout.js";

// 쿠버네티스가 이 시간 안에 답하지 않으면 요청을 끊습니다. 실행됐는지는 알 수 없습니다(결정 8).
export const KUBE_ACTION_TIMEOUT_MS = 10_000;

// 트래픽에서 빼기를 계획하려고 새로 읽은 Pod입니다.
export interface KubePodObject {
  uid: string;
  resourceVersion: string;
  labels: Record<string, string>;
  terminating: boolean;
  isolated: boolean;
  // 이 Pod를 관리하는 ReplicaSet(controller owner)입니다.
  replicaSet: string | undefined;
}

export interface KubeReplicaSetObject {
  name: string;
  deployment: string | undefined;
  // selector.matchLabels입니다. matchExpressions만 있으면 undefined입니다.
  matchLabels: Record<string, string> | undefined;
}

export interface KubeServiceObject {
  name: string;
  selector: Record<string, string> | undefined;
}

// Deployment의 scale 하위 자원입니다. uid는 Deployment의 uid입니다.
export interface KubeScaleObject {
  uid: string;
  replicas: number;
}

// 전체 재시작과 롤백이 새로 읽는 Deployment입니다. template은 쿠버네티스가 준 JSON 그대로입니다(T29 결정 9).
export interface KubeDeploymentObject {
  uid: string;
  generation: number;
  observedGeneration: number;
  paused: boolean;
  annotations: Record<string, string>;
  template: JsonObject;
}

// 롤백이 고르는 ReplicaSet입니다. owner는 controller인 Deployment의 uid입니다.
export interface KubeRevisionObject {
  name: string;
  uid: string;
  owner: string | undefined;
  revision: number | undefined;
  createdAt: number | undefined;
  annotations: Record<string, string>;
  template: JsonObject;
}

// 스케일 조정의 merge patch 본문입니다(T24 결정 7). metadata.uid는 precondition이라 같은 이름의 새 Deployment면
// 쿠버네티스가 409로 거부합니다. resourceVersion은 넣지 않습니다(Deployment status가 자주 바뀌어 헛된 충돌이 남).
export function scalePatch(uid: string, replicas: number): object {
  return { metadata: { uid }, spec: { replicas } };
}

export interface KubeActions {
  // Pod를 지웁니다. uid가 다르면(같은 이름의 다른 Pod) 쿠버네티스가 409로 거부합니다.
  deletePod(pod: PodRef, uid: string): Promise<void>;
  readPod(pod: PodRef): Promise<KubePodObject>;
  readReplicaSet(
    namespace: string,
    name: string,
  ): Promise<KubeReplicaSetObject>;
  listServices(namespace: string): Promise<KubeServiceObject[]>;
  // merge patch입니다. 본문의 metadata.resourceVersion이 지금과 다르면 쿠버네티스가 409로 거부합니다.
  patchPod(pod: PodRef, body: object): Promise<void>;
  readDeploymentScale(
    namespace: string,
    name: string,
  ): Promise<KubeScaleObject>;
  // replica 수를 바꿉니다(scalePatch). uid가 지금 Deployment와 다르면 쿠버네티스가 409로 거부합니다.
  patchDeploymentScale(
    namespace: string,
    name: string,
    uid: string,
    replicas: number,
  ): Promise<void>;
  readDeployment(
    namespace: string,
    name: string,
  ): Promise<KubeDeploymentObject>;
  listReplicaSets(namespace: string): Promise<KubeRevisionObject[]>;
  // merge patch입니다(전체 재시작, restartPatch). 본문의 metadata.uid가 지금과 다르면 쿠버네티스가 422로 거부합니다.
  mergePatchDeployment(
    namespace: string,
    name: string,
    body: object,
  ): Promise<void>;
  // JSON Patch입니다(롤백, planRollback). test 연산이 맞지 않으면 쿠버네티스가 422로 거부합니다.
  jsonPatchDeployment(
    namespace: string,
    name: string,
    operations: readonly object[],
  ): Promise<void>;
}

// 요청마다 시간 제한 신호를 넣는 미들웨어입니다. client-node의 기본 미들웨어(User-Agent) 뒤에 붙입니다.
// keepBody를 주면 응답 본문을 글 그대로 건넵니다. client-node의 모델은 모르는 필드를 버리므로
// 롤백에 쓸 객체는 이 글을 읽습니다(docs/guides/T29.md 결정 9).
function timeoutOptions(
  timeoutMs: number,
  keepBody?: (text: string) => void,
): ConfigurationOptions<ObservableMiddleware> {
  return {
    middleware: [
      {
        pre: (request) => {
          request.setSignal(AbortSignal.timeout(timeoutMs));
          return new Observable(Promise.resolve(request));
        },
        post: (response) => {
          if (keepBody === undefined) {
            return new Observable(Promise.resolve(response));
          }
          // 본문은 한 번만 읽을 수 있으므로 읽은 글로 응답을 다시 만들어 넘깁니다.
          return new Observable(
            response.body.text().then((text) => {
              keepBody(text);
              return new ResponseContext(
                response.httpStatusCode,
                response.headers,
                new SelfDecodingBody(Promise.resolve(Buffer.from(text))),
              );
            }),
          );
        },
      },
    ],
    middlewareMergeStrategy: "append",
  };
}

function controllerName(
  metadata: V1ObjectMeta | undefined,
  kind: string,
): string | undefined {
  return metadata?.ownerReferences?.find(
    (reference) => reference.controller === true && reference.kind === kind,
  )?.name;
}

export function createKubeActions(
  connection: KubeConnection,
  timeoutMs = KUBE_ACTION_TIMEOUT_MS,
): KubeActions {
  const core = connection.config.makeApiClient(CoreV1Api);
  const apps = connection.config.makeApiClient(AppsV1Api);
  return {
    async deletePod(pod, uid) {
      // 유예 시간은 Pod의 terminationGracePeriodSeconds(기본 30초)를 그대로 씁니다(결정 9).
      await core.deleteNamespacedPod(
        {
          namespace: pod.namespace,
          name: pod.name,
          body: { preconditions: { uid } },
        },
        timeoutOptions(timeoutMs),
      );
    },

    async readPod(pod) {
      const object = await core.readNamespacedPod(
        { namespace: pod.namespace, name: pod.name },
        timeoutOptions(timeoutMs),
      );
      const metadata = object.metadata;
      return {
        uid: metadata?.uid ?? "",
        resourceVersion: metadata?.resourceVersion ?? "",
        labels: { ...(metadata?.labels ?? {}) },
        terminating: metadata?.deletionTimestamp != null,
        isolated: readIsolation(metadata) !== undefined,
        replicaSet: controllerName(metadata, "ReplicaSet"),
      };
    },

    async readReplicaSet(namespace, name) {
      const object = await apps.readNamespacedReplicaSet(
        { namespace, name },
        timeoutOptions(timeoutMs),
      );
      const matchLabels = object.spec?.selector.matchLabels;
      return {
        name,
        deployment: controllerName(object.metadata, "Deployment"),
        matchLabels:
          matchLabels === undefined || Object.keys(matchLabels).length === 0
            ? undefined
            : { ...matchLabels },
      };
    },

    async listServices(namespace) {
      const list = await core.listNamespacedService(
        { namespace },
        timeoutOptions(timeoutMs),
      );
      return list.items.map((service) => ({
        name: service.metadata?.name ?? "",
        selector:
          service.spec?.selector === undefined
            ? undefined
            : { ...service.spec.selector },
      }));
    },

    async patchPod(pod, body) {
      // client-node는 patch를 JSON Patch로 보내므로 Content-Type을 merge patch로 바꿉니다.
      await core.patchNamespacedPod(
        { namespace: pod.namespace, name: pod.name, body },
        setHeaderOptions(
          "Content-Type",
          PatchStrategy.MergePatch,
          timeoutOptions(timeoutMs),
        ),
      );
    },

    async readDeploymentScale(namespace, name) {
      const scale = await apps.readNamespacedDeploymentScale(
        { namespace, name },
        timeoutOptions(timeoutMs),
      );
      return {
        uid: scale.metadata?.uid ?? "",
        replicas: scale.spec?.replicas ?? 0,
      };
    },

    async patchDeploymentScale(namespace, name, uid, replicas) {
      await apps.patchNamespacedDeploymentScale(
        { namespace, name, body: scalePatch(uid, replicas) },
        setHeaderOptions(
          "Content-Type",
          PatchStrategy.MergePatch,
          timeoutOptions(timeoutMs),
        ),
      );
    },

    async readDeployment(namespace, name) {
      let body = "";
      await apps.readNamespacedDeployment(
        { namespace, name },
        timeoutOptions(timeoutMs, (text) => {
          body = text;
        }),
      );
      return parseDeploymentObject(JSON.parse(body));
    },

    async listReplicaSets(namespace) {
      let body = "";
      await apps.listNamespacedReplicaSet(
        { namespace },
        timeoutOptions(timeoutMs, (text) => {
          body = text;
        }),
      );
      return parseReplicaSetList(JSON.parse(body));
    },

    async mergePatchDeployment(namespace, name, body) {
      await apps.patchNamespacedDeployment(
        { namespace, name, body },
        setHeaderOptions(
          "Content-Type",
          PatchStrategy.MergePatch,
          timeoutOptions(timeoutMs),
        ),
      );
    },

    async jsonPatchDeployment(namespace, name, operations) {
      await apps.patchNamespacedDeployment(
        { namespace, name, body: operations },
        setHeaderOptions(
          "Content-Type",
          PatchStrategy.JsonPatch,
          timeoutOptions(timeoutMs),
        ),
      );
    },
  };
}
