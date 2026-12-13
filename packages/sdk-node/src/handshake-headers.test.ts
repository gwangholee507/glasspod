// SDK가 /agent에 보내는 접속 헤더를 실제 WebSocket으로 봅니다(docs/guides/T38.md). 서버는 Origin이 있는 접속을
// Glasspod-Sdk 헤더가 있을 때만 받으므로, 이 헤더가 빠지면 Origin을 보내는 앱의 SDK가 붙지 못합니다.
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connection } from "./connection.js";

// undici의 setGlobalOrigin이 값을 두는 곳입니다. 설정하면 Node의 내장 WebSocket이 Origin을 보냅니다.
const GLOBAL_ORIGIN = Symbol.for("undici.globalOrigin.1");

let server: Server;
let connection: Connection | undefined;

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});

afterEach(() => {
  connection?.stop();
  server.close();
  Reflect.deleteProperty(globalThis, GLOBAL_ORIGIN);
  vi.restoreAllMocks();
});

// SDK를 접속시키고 업그레이드 요청의 헤더를 돌려줍니다. 접속은 받지 않고 끊습니다.
async function handshake(): Promise<IncomingHttpHeaders> {
  const { port } = server.address() as AddressInfo;
  const upgraded = once(server, "upgrade");
  let seq = 0;
  connection = new Connection({
    serverUrl: `ws://127.0.0.1:${port}/agent`,
    pod: { namespace: "shop", name: "orders-1" },
    instanceId: "i-1",
    nextSeq: () => seq++,
  });
  connection.start();
  const [request, socket] = await upgraded;
  socket.destroy();
  return request.headers;
}

describe("agent handshake headers", () => {
  it("sends Glasspod-Sdk and no Origin", async () => {
    const headers = await handshake();
    expect(headers["glasspod-sdk"]).toBe("node");
    expect(headers.origin).toBeUndefined();
  });

  it("still sends Glasspod-Sdk when the app has set a global origin", async () => {
    Reflect.set(globalThis, GLOBAL_ORIGIN, new URL("http://app.example"));
    const headers = await handshake();
    expect(headers.origin).toBe("http://app.example");
    expect(headers["glasspod-sdk"]).toBe("node");
  });
});
