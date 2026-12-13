// /agent에 브라우저의 페이지가 여는 WebSocket을 접속 단계에서 거절합니다(docs/guides/T38.md).
// WebSocket에는 같은 출처 정책이 없어, 다른 사이트의 스크립트가 localhost의 /agent에 가짜 hello를 보낼 수 있습니다.
// 브라우저는 늘 Origin 헤더를 붙이고 임의 헤더는 붙이지 못합니다. 그런데 Node SDK도 앱이 undici의 setGlobalOrigin을
// 쓰면 Origin을 보내고 지울 수 없으므로, 브라우저가 보낼 수 없는 Glasspod-Sdk 헤더가 있으면 받습니다.
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { AGENT_SDK_HEADER } from "@glasspod/protocol";
import { createDistinctWarn } from "./distinct-log.js";

const REFUSED_MESSAGE = "browser connections are not allowed on /agent";

// 거절해야 하면 그 접속의 Origin을, 받아도 되면 undefined를 돌려줍니다. 두 헤더의 값은 보지 않습니다
// (Origin: null, 빈 값, 서버와 같은 출처도 브라우저가 보낼 수 있음).
export function refusedOrigin(
  headers: IncomingHttpHeaders,
): string | undefined {
  if (headers[AGENT_SDK_HEADER] !== undefined) {
    return undefined;
  }
  // 핸드셰이크 버전 8(옛 초안)은 Origin 대신 Sec-WebSocket-Origin을 씁니다. ws는 그 버전도 받습니다.
  const origin = headers.origin ?? headers["sec-websocket-origin"];
  return Array.isArray(origin) ? origin.join(", ") : origin;
}

// WebSocketServer의 verifyClient입니다. ws는 인자가 둘이면 done을 부를 때까지 접속을 열지 않습니다.
export function createOriginCheck(): (
  info: { req: IncomingMessage },
  done: (result: boolean, code?: number, message?: string) => void,
) => void {
  const warn = createDistinctWarn("agent origin not allowed", "origin");

  return (info, done) => {
    const origin = refusedOrigin(info.req.headers);
    if (origin === undefined) {
      done(true);
      return;
    }
    warn(origin, { remote: info.req.socket.remoteAddress });
    done(false, 403, REFUSED_MESSAGE);
  };
}
