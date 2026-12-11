// Glasspod 서버를 시작합니다. HTTP(/health, /api, GLASSPOD_WEB_DIR이 있으면 웹 화면)와 SDK WebSocket(/agent)을 같은 포트에서 받습니다.
// 쿠버네티스 watch는 그 뒤에서 시작합니다(docs/guides/T12.md). Pod 상태 판단은 1초마다 합니다(docs/guides/T13.md).
// 판단 뒤에 웹 화면용 목록을 다시 만들어 바뀐 것을 SSE로 보냅니다(docs/guides/T14.md).
// 조치는 GLASSPOD_ACTION_NAMESPACES의 namespace에서만 실행합니다(docs/guides/T21.md).
// 자동 규칙은 GLASSPOD_RULES_FILE을 5초마다 읽고, 판단 주기마다 지표 비교 뒤에 봅니다(docs/guides/T28.md).
import { createServer } from "node:http";
import { PROTOCOL_VERSION } from "@glasspod/protocol";
import { ActionService } from "./actions.js";
import { AGENT_PATH, attachAgentServer } from "./agent.js";
import { AgentRegistry } from "./agents.js";
import { createApp } from "./app.js";
import { createClock } from "./clock.js";
import { PodFeed } from "./feed.js";
import { OutlierMonitor } from "./outliers.js";
import { ClusterState } from "./cluster.js";
import { loadConfig } from "./config.js";
import type { ServerConfig } from "./config.js";
import { chooseAgentVerify, podIpVerifier, tokenVerifier } from "./identity.js";
import type { AgentVerifier, AgentVerifyMode } from "./identity.js";
import { createTokenReviewer } from "./token-review.js";
import { chooseKubeSource, loadKubeConfig } from "./kube.js";
import { createKubeActions } from "./kube-actions.js";
import type { KubeConnection, KubeSource } from "./kube.js";
import { log } from "./log.js";
import { AppStates } from "./pods.js";
import { RuleEngine } from "./rule-engine.js";
import { RulesSource } from "./rules-file.js";
import { STATUS_INTERVAL_MS, StatusMonitor } from "./status-monitor.js";
import { MemoryStore } from "./store/memory.js";
import { describeDatabase, PostgresStore } from "./store/postgres.js";
import { StreamHub } from "./stream.js";
import type { Store } from "./store/store.js";
import { describeStoreError } from "./store/write-queue.js";
import { ClusterWatcher } from "./watch.js";
import { loadWebFiles } from "./web.js";
import type { WebFiles } from "./web.js";

// 종료 신호를 받은 뒤 이 시간 안에 정리가 끝나지 않으면 강제로 끝냅니다.
const SHUTDOWN_TIMEOUT_MS = 5_000;
// 30분 지난 기록을 지우는 주기와, 보관 현황을 로그에 남기는 주기입니다(docs/guides/T11.md).
const PRUNE_INTERVAL_MS = 60_000;
const STATS_INTERVAL_MS = 5 * 60_000;
// 서버가 내려갈 때 SDK 연결을 닫는 WebSocket 종료 코드입니다(1001: going away).
const CLOSE_GOING_AWAY = 1001;

let config: ServerConfig;
// 쿠버네티스에 붙을 설정입니다. 정하지 않았으면 watch 없이 SDK 연결만 받습니다.
let kubeSource: KubeSource;
let kube: KubeConnection | undefined;
// SDK 신원 확인 방식입니다. 클러스터 안에서는 기본으로 접속 IP를 Pod IP와 대조합니다(docs/guides/T25.md).
// token이면 hello에 실린 ServiceAccount 토큰을 TokenReview로 검증합니다(docs/guides/T30.md).
let agentVerify: AgentVerifyMode;
// 웹 화면 빌드 결과입니다. GLASSPOD_WEB_DIR가 없으면 화면 없이 API만 받습니다(docs/guides/T20.md 결정 1).
let web: WebFiles | undefined;
try {
  config = loadConfig(process.env);
  web = config.webDir === undefined ? undefined : loadWebFiles(config.webDir);
  kubeSource = chooseKubeSource(config.kubeContext, process.env);
  agentVerify = chooseAgentVerify(config.agentVerify, kubeSource.kind);
  if (kubeSource.kind !== "disabled") {
    kube = loadKubeConfig(kubeSource);
  }
} catch (error) {
  log.error("invalid configuration", {
    detail: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
}

// 신원 확인기를 만듭니다. off면 없습니다(hello의 Pod 이름을 그대로 믿음).
// cluster는 아래에서 만들고, 이 함수는 그 뒤에 부릅니다.
function createAgentVerifier(): AgentVerifier | undefined {
  switch (agentVerify) {
    case "pod-ip":
      return podIpVerifier(cluster, config.namespaces);
    case "token":
      // chooseAgentVerify가 쿠버네티스 연결 없는 token을 막으므로 kube가 있습니다.
      if (kube === undefined) {
        throw new Error("token verification needs a kubernetes connection");
      }
      return tokenVerifier({
        review: createTokenReviewer(kube, { audience: config.tokenAudience }),
        cluster,
        namespaces: config.namespaces,
      });
    case "off":
      return undefined;
  }
}

// 저장소를 만듭니다. postgres는 접속해 테이블을 만든 뒤에 돌려주고, 실패하면 서버를 끝냅니다(docs/guides/T32.md 결정 6).
async function createStore(): Promise<Store> {
  switch (config.store) {
    case "memory":
      return new MemoryStore();
    case "postgres": {
      // loadConfig가 postgres면 접속 주소를 요구합니다.
      const url = config.databaseUrl as string;
      const where = { store: "postgres", ...describeDatabase(url) };
      try {
        const postgres = await PostgresStore.connect(url);
        log.info("store ready", where);
        return postgres;
      } catch (error) {
        log.error("store unavailable", {
          ...where,
          detail: describeStoreError(error),
        });
        process.exit(1);
      }
    }
  }
}

// hello를 받아들인 SDK 연결 목록입니다. HTTP API가 여기서 연결을 찾아 request를 보냅니다.
const agents = new AgentRegistry();
// SDK에서 받은 기록(지표·event·연결)과 지워진 Pod를 30분 들고 있는 저장소입니다.
const store = await createStore();
// 판단용 시각은 같은 시계끼리만 견줄 수 있으므로 하나를 만들어 모두에게 줍니다(docs/guides/T35.md 결정 5, 7).
const clock = createClock({
  onPause: (skippedMs) => {
    log.warn("server paused", { skippedMs: Math.round(skippedMs) });
  },
});
// SDK 쪽 Pod별 지금 상태입니다. 받은 메시지를 기록으로 바꿔 저장소에 넣습니다. T13 상태 판단이 읽습니다.
const apps = new AppStates(store, clock);
// 쿠버네티스 watch가 채우는 지금 상태입니다. T13 상태 판단과 T14 조회 API가 읽습니다.
const cluster = new ClusterState();
// SDK 상태와 쿠버네티스 상태를 합친 Pod별 판단입니다. 판단이 바뀌면 저장소에 남깁니다.
const statuses = new StatusMonitor({
  apps,
  cluster,
  store,
  metricsIntervalMs: config.metricsIntervalMs,
  clock,
});
// 같은 Deployment의 다른 Pod와 지표를 비교해 눈에 띄게 높은 값을 찾습니다(docs/guides/T34.md). 판단과 따로입니다.
const outliers = new OutlierMonitor({
  statuses,
  apps,
  cluster,
  metricsIntervalMs: config.metricsIntervalMs,
  clock,
});
// 판단 주기마다 만드는 웹 화면용 목록과, 그 변화를 받는 SSE 연결입니다.
const feed = new PodFeed({
  statuses,
  apps,
  cluster,
  namespaces: config.namespaces,
  actionNamespaces: config.actionNamespaces,
  metricsIntervalMs: config.metricsIntervalMs,
  clock,
  outliers,
  // 규칙 엔진은 조치(actions)를 쓰므로 아래에서 만듭니다. 판단 주기에만 부르므로 그때는 만들어져 있습니다.
  rules: { view: () => rules.view() },
});
const streams = new StreamHub();
// 조치 실행과 기록입니다. 끝난 조치는 다음 판단 주기의 SSE changes로 화면에 갑니다.
const actions = new ActionService({
  actionNamespaces: config.actionNamespaces,
  cluster,
  kube: kube === undefined ? undefined : createKubeActions(kube),
  store,
  onRecorded: (item) => feed.queueAction(item),
  // 트래픽에서 뺄 때 '격리할 때 판단'으로 남깁니다(docs/guides/T23.md 결정 5).
  statusOf: (pod) => statuses.get(pod)?.status,
  // 그때 다른 Pod보다 높던 값도 남깁니다(docs/guides/T28.md 결정 21).
  outliersOf: (pod) => outliers.get(pod).map((outlier) => outlier.metric),
});
// 자동 규칙 파일과 규칙 엔진입니다(docs/guides/T28.md). 발동 기록은 다음 판단 주기의 SSE changes로 화면에 갑니다.
const rulesSource = new RulesSource({ path: config.rulesFile });
const rules = new RuleEngine({
  source: rulesSource,
  statuses,
  apps,
  cluster,
  outliers,
  actions,
  store,
  namespaces: config.namespaces,
  actionNamespaces: config.actionNamespaces,
  metricsIntervalMs: config.metricsIntervalMs,
  clock,
  onFiring: (firing) => feed.queueRuleFiring(firing),
});
// Pod가 지워지면 마지막 요약을 남기고, 그 Pod의 SDK 연결이 남아 있으면 닫습니다(docs/guides/T13.md 결정 4).
// Pod에 대한 쿠버네티스 Event는 저장소에 30분 남깁니다(docs/guides/T19.md 결정 8).
const watcher =
  kube === undefined
    ? undefined
    : new ClusterWatcher(
        kube,
        config.namespaces,
        cluster,
        (pod) => {
          apps.podDeleted(pod);
          agents.disconnect(pod, "pod deleted");
        },
        (event) => {
          store.addKubeEvent(event).catch((error: unknown) => {
            log.warn("kube event not stored", {
              detail: error instanceof Error ? error.message : String(error),
            });
          });
        },
      );
const server = createServer(
  createApp({
    agents,
    apps,
    store,
    feed,
    streams,
    actions,
    rules,
    metricsIntervalMs: config.metricsIntervalMs,
    allowedHosts: config.allowedHosts,
    ...(web === undefined ? {} : { web }),
  }),
);
const agentServer = attachAgentServer(
  server,
  config,
  agents,
  apps,
  createAgentVerifier(),
);
const pruneTimer = setInterval(() => void apps.prune(), PRUNE_INTERVAL_MS);
const statsTimer = setInterval(() => void apps.logStats(), STATS_INTERVAL_MS);
const statusTimer = setInterval(() => {
  try {
    const changes = statuses.evaluate();
    outliers.evaluate();
    rules.evaluate();
    streams.broadcast(feed.refresh(changes));
  } catch (error) {
    log.error("pod status failed", {
      detail: error instanceof Error ? error.message : String(error),
    });
  }
}, STATUS_INTERVAL_MS);

server.on("error", (error) => {
  log.error("server error", { detail: error.message });
  process.exit(1);
});

server.listen(config.port, () => {
  log.info("server listening", {
    port: config.port,
    agentPath: AGENT_PATH,
    protocol: PROTOCOL_VERSION,
    metricsIntervalMs: config.metricsIntervalMs,
    maxEventsPerMinute: config.maxEventsPerMinute,
    heartbeatIntervalMs: config.heartbeatIntervalMs,
    store: store.kind,
    // 비면 조치가 꺼져 있습니다(docs/guides/T21.md 결정 2).
    actionNamespaces: config.actionNamespaces.join(",") || "none",
    // SDK 신원 확인입니다. off면 hello의 Pod 이름을 그대로 믿습니다(docs/guides/T25.md 결정 2).
    agentVerify,
    // 토큰으로 확인할 때 받는 audience입니다(docs/guides/T30.md 결정 8).
    tokenAudience: agentVerify === "token" ? config.tokenAudience : undefined,
    rulesFile: config.rulesFile ?? "none",
    // 웹 화면을 제공하는 폴더입니다. none이면 API만 받습니다(docs/guides/T20.md 결정 10).
    webDir: web?.dir ?? "none",
    // localhost와 IP 주소 말고 Host 헤더로 받는 이름입니다(docs/guides/T37.md 결정 8). none이면 더한 이름이 없습니다.
    allowedHosts: config.allowedHosts.join(",") || "none",
  });
  rulesSource.start();
  // 서버 시작을 기다리게 하지 않습니다. 클러스터에 닿지 않으면 watch가 스스로 다시 시도합니다.
  if (watcher === undefined) {
    log.warn("kube watch disabled", {
      detail: kubeSource.kind === "disabled" ? kubeSource.reason : undefined,
    });
  } else {
    void watcher.start();
  }
});

let shuttingDown = false;

function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  log.info("shutting down", { signal });

  void watcher?.stop();
  clearInterval(pruneTimer);
  clearInterval(statsTimer);
  clearInterval(statusTimer);
  rulesSource.stop();
  // 열린 SSE 응답이 있으면 server.close()가 끝나지 않으므로 먼저 닫습니다.
  streams.closeAll();
  // SDK 연결이 닫힐 때 '연결 끊김'을 저장하므로, 모두 닫힌 뒤에 저장소를 닫습니다(docs/guides/T32.md 결정 15).
  const agentsClosed = Promise.all(
    [...agentServer.clients].map(
      (client) =>
        new Promise<void>((resolve) => {
          client.once("close", () => resolve());
          client.close(CLOSE_GOING_AWAY, "server shutting down");
        }),
    ),
  );
  agentServer.close();
  server.close(() => {
    void agentsClosed.then(() => store.close()).finally(() => process.exit(0));
  });

  setTimeout(() => {
    log.warn("shutdown timed out, exiting", { timeoutMs: SHUTDOWN_TIMEOUT_MS });
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
