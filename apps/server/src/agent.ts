// SDK의 WebSocket 연결(/agent)을 받습니다(design.md 7.1).
// 브라우저의 페이지가 연 접속은 열리기 전에 403으로 거절합니다(origin-check.ts, T38).
// 첫 메시지로 hello를 받아 welcome 또는 reject로 답하고, 그 뒤 메시지는 검증만 합니다.
// 신원 확인이 켜져 있으면 hello의 Pod가 접속 IP(T25) 또는 ServiceAccount 토큰(T30)과 맞는 것을 확인한 뒤에 welcome을 보냅니다(identity.ts).
// hello에 실린 토큰은 handshake.ts가 떼어 내므로, 이 파일의 hello(연결 목록과 저장소에 들어가는 값)에는 토큰이 없습니다.
// welcome 뒤에는 heartbeat를 주기마다 보내 SDK가 응답 없는 연결을 알아채게 합니다(design.md 7.4).
// hello를 받아들인 연결은 연결 목록(agents.ts)에 넣고, response는 그 연결에 넘겨 기다리던 요청과 짝짓습니다(T09).
// 연결, 메시지, 끊김은 AppStates(pods.ts)에 넘겨 지금 상태와 기록을 만듭니다(T11).
import type { IncomingMessage, Server } from "node:http";
import { WebSocketServer } from "ws";
import type { RawData, WebSocket } from "ws";
import { parseSdkMessage } from "@glasspod/protocol";
import type { HelloMessage, WelcomeMessage } from "@glasspod/protocol";
import { AgentSession } from "./agents.js";
import type { AgentRegistry } from "./agents.js";
import type { ServerConfig } from "./config.js";
import { decideHello, rejectMessage } from "./handshake.js";
import type { RejectReason } from "./handshake.js";
import type { AgentVerifier } from "./identity.js";
import { log } from "./log.js";
import type { LogFields } from "./log.js";
import { createOriginCheck } from "./origin-check.js";
import type { AppStates } from "./pods.js";

export const AGENT_PATH = "/agent";

// 메시지 하나의 최대 크기입니다. ws 기본값(100MiB)은 너무 커서 줄입니다. 넘으면 ws가 1009로 연결을 닫습니다.
const MAX_MESSAGE_BYTES = 1024 * 1024;
// 메시지 하나를 나눠 보낼 수 있는 조각 수입니다. 조각마다 큰 수신 버퍼가 붙들려 서버 메모리가 바닥나던 문제
// (GHSA-rx28-c24h-x234)는 ws 8.23.2부터 고쳐졌고, ws 기본값(16,384)보다 작은 이 한도는 한 겹 더 두는 것입니다(T43).
// Java SDK(JDK 내장 WebSocket)는 16KiB씩 나눠 1MiB 메시지가 65조각이고, Node SDK는 나누지 않습니다.
// 넘으면 ws가 1008로 연결을 닫습니다.
const MAX_MESSAGE_FRAGMENTS = 128;
// 연결한 뒤 이 시간 안에 hello가 없으면 거절합니다.
const HELLO_TIMEOUT_MS = 10_000;
// reject를 보낸 뒤 닫을 때 쓰는 WebSocket 종료 코드입니다(1008: 정책 위반).
const CLOSE_POLICY_VIOLATION = 1008;
// heartbeat 메시지는 늘 같으므로 한 번만 만듭니다.
const HEARTBEAT_TEXT = JSON.stringify({ type: "heartbeat" });

export function attachAgentServer(
  server: Server,
  config: ServerConfig,
  agents: AgentRegistry,
  apps: AppStates,
  // 없으면 hello의 Pod 이름을 그대로 믿습니다.
  verifier?: AgentVerifier,
): WebSocketServer {
  // path가 다른 업그레이드 요청은 ws가 400으로 거절합니다.
  const agentServer = new WebSocketServer({
    server,
    path: AGENT_PATH,
    maxPayload: MAX_MESSAGE_BYTES,
    maxFragments: MAX_MESSAGE_FRAGMENTS,
    // 신원 확인 방식과 상관없이 늘 검사합니다.
    verifyClient: createOriginCheck(),
  });
  agentServer.on("connection", (socket, request) =>
    handleConnection(socket, request, config, agents, apps, verifier),
  );
  // http 서버의 오류(예: 포트 사용 중)가 여기로도 전달됩니다. 처리는 index.ts의 서버 오류 처리에서 합니다.
  agentServer.on("error", () => {});
  return agentServer;
}

function handleConnection(
  socket: WebSocket,
  request: IncomingMessage,
  config: ServerConfig,
  agents: AgentRegistry,
  apps: AppStates,
  verifier: AgentVerifier | undefined,
): void {
  const remote = request.socket.remoteAddress;
  // 올바른 첫 hello입니다. 신원 확인이 끝나기 전에는 이 Pod라고 주장하는 것일 뿐입니다.
  let hello: HelloMessage | undefined;
  // hello를 받아들인 뒤의 연결입니다. 연결 목록에 들어가고, 연결이 끝나면 빠집니다.
  let session: AgentSession | undefined;
  let rejected = false;
  // 신원 확인을 기다리는 것을 그만두는 함수입니다.
  let stopVerifying: (() => void) | undefined;
  // welcome을 보낸 뒤 heartbeat를 보내는 타이머입니다. 연결이 끝나면 멈춥니다.
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

  // 로그에 붙이는 연결 정보입니다. hello를 받은 뒤에는 Pod와 인스턴스를 붙입니다.
  const fields = (): LogFields =>
    hello === undefined
      ? { remote }
      : {
          remote,
          pod: `${hello.pod.namespace}/${hello.pod.name}`,
          instance: hello.instanceId,
        };

  // 지금 상태와 기록을 만들다 난 예외는 오류 한 줄만 남기고 연결은 유지합니다.
  // 메시지 하나 때문에 서버가 죽으면 메모리에 든 기록을 모두 잃습니다.
  const record = (action: () => void): void => {
    try {
      action();
    } catch (error) {
      log.error("app state failed", {
        ...fields(),
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const reject = (reason: RejectReason, detail: string): void => {
    rejected = true;
    clearTimeout(helloTimer);
    log.warn("hello rejected", { ...fields(), reason, detail });
    socket.send(JSON.stringify(rejectMessage(reason)));
    socket.close(CLOSE_POLICY_VIOLATION, reason);
  };

  const helloTimer = setTimeout(
    () => reject("hello-timeout", `no hello within ${HELLO_TIMEOUT_MS}ms`),
    HELLO_TIMEOUT_MS,
  );

  // hello를 받아들입니다. 여기부터 연결 목록과 지금 상태에 들어갑니다. verified는 신원 확인 결과의 로그 필드입니다.
  const accept = (
    accepted: HelloMessage,
    welcome: WelcomeMessage,
    verified: LogFields,
  ): void => {
    socket.send(JSON.stringify(welcome));
    // SDK는 이 메시지에 답하지 않습니다. 응답이 없다고 서버가 연결을 닫지도 않습니다.
    // 앱의 이벤트 루프가 막히면 SDK가 답할 수 없어, 앱 멈춤과 연결 끊김을 구분하지 못하게 되기 때문입니다.
    heartbeatTimer = setInterval(() => {
      if (socket.readyState === socket.OPEN) {
        socket.send(HEARTBEAT_TEXT);
      }
    }, config.heartbeatIntervalMs);
    log.info("hello accepted", {
      ...fields(),
      sdk: `${accepted.sdk.lang}@${accepted.sdk.version}`,
      protocol: accepted.protocol,
      ...verified,
    });
    session = new AgentSession({
      hello: accepted,
      fields: fields(),
      send: (text) => {
        if (socket.readyState !== socket.OPEN) {
          return false;
        }
        socket.send(text);
        return true;
      },
      close: (code, reason) => socket.close(code, reason),
    });
    const previous = agents.add(session);
    if (previous !== undefined) {
      log.info("agent replaced", {
        ...fields(),
        previous: previous.hello.instanceId,
      });
    }
    const current = session;
    record(() => apps.connect(current));
  };

  // 올바른 hello를 받은 뒤입니다. 신원 확인이 켜져 있으면 확인한 뒤에 받아들입니다.
  // token은 확인에만 쓰고 어디에도 남기지 않습니다.
  const identify = (
    claim: HelloMessage,
    token: string | undefined,
    welcome: WelcomeMessage,
  ): void => {
    if (verifier === undefined) {
      accept(claim, welcome, {});
      return;
    }
    const startedAt = performance.now();
    stopVerifying = verifier.verify(
      { pod: claim.pod, remote, token },
      (result, waited) => {
        // 닫히는 중인 연결은 받지 않습니다. 같은 Pod의 다른 연결을 밀어내지 않게 합니다.
        if (socket.readyState !== socket.OPEN) {
          return;
        }
        if (!result.verified) {
          reject(result.reason, result.detail);
          return;
        }
        accept(claim, welcome, {
          verified: verifier.method,
          waitedMs: waited
            ? Math.round(performance.now() - startedAt)
            : undefined,
        });
      },
    );
  };

  log.info("agent connected", fields());

  socket.on("message", (data, isBinary) => {
    // 거절한 뒤 닫히기 전에 들어온 메시지는 보지 않습니다.
    if (rejected) {
      return;
    }

    if (hello === undefined) {
      if (isBinary) {
        reject("invalid-hello", "binary frame");
        return;
      }
      const decision = decideHello(toText(data), config);
      if (!decision.accepted) {
        reject(decision.reason, decision.detail);
        return;
      }
      clearTimeout(helloTimer);
      hello = decision.hello;
      identify(decision.hello, decision.token, decision.welcome);
      return;
    }

    // 신원 확인을 기다리는 중입니다. SDK는 welcome 전에는 아무것도 보내지 않습니다.
    if (session === undefined) {
      log.warn("message ignored", { ...fields(), detail: "before welcome" });
      return;
    }

    // hello 뒤의 잘못된 메시지는 경고만 남기고 연결은 유지합니다. SDK 버그 하나로 다른 데이터까지 잃지 않게 하려는 것입니다.
    if (isBinary) {
      log.warn("message ignored", { ...fields(), detail: "binary frame" });
      return;
    }
    const result = parseSdkMessage(toText(data));
    if (!result.ok) {
      log.warn("message ignored", { ...fields(), detail: result.error });
      return;
    }
    const message = result.message;
    if (message.type === "hello") {
      log.warn("message ignored", { ...fields(), detail: "duplicate hello" });
    }
    // 답은 기다리던 요청과 짝짓습니다. 로그는 짝지은 쪽(agents.ts)에서 남깁니다.
    if (message.type === "response") {
      session.receive(message);
    }
    // metrics와 event는 기록하고, 모든 메시지(무시한 두 번째 hello 포함)의 seq로 누락을 봅니다.
    // 메시지마다 로그는 남기지 않습니다(T11).
    const current = session;
    record(() => apps.receive(current, message));
  });

  socket.on("close", (code, reason) => {
    clearTimeout(helloTimer);
    stopVerifying?.();
    clearInterval(heartbeatTimer);
    if (session !== undefined) {
      const closed = session;
      session.close();
      agents.remove(session);
      record(() => apps.disconnect(closed, code));
    }
    log.info("agent disconnected", {
      ...fields(),
      code,
      reason: reason.toString() || undefined,
    });
  });

  // 'error'를 받지 않으면 프로세스가 멈춥니다. 메시지가 너무 크거나 프레임이 잘못되면 여기로 옵니다.
  socket.on("error", (error) => {
    log.warn("agent connection error", { ...fields(), detail: error.message });
  });
}

// ws는 기본 설정에서 Buffer를 주지만, 타입에 있는 다른 모양도 문자열로 바꿉니다.
function toText(data: RawData): string {
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString("utf8");
  }
  return data.toString("utf8");
}
