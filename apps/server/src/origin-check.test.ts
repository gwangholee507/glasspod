// /agent에 브라우저가 여는 접속을 거절하는지 실제 WebSocket으로 봅니다(docs/guides/T38.md '판단 표').
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import type { ClientOptions } from "ws";
import { AGENT_PATH, attachAgentServer } from "./agent.js";
import { AgentRegistry } from "./agents.js";
import { loadConfig } from "./config.js";
import { fakeClock } from "./fake-clock.js";
import type { AgentVerifier } from "./identity.js";
import { refusedOrigin } from "./origin-check.js";
import { AppStates } from "./pods.js";
import { MemoryStore } from "./store/memory.js";

const pod = { namespace: "shop", name: "orders-1" };
const hello = JSON.stringify({
  type: "hello",
  seq: 0,
  ts: 1,
  protocol: 1,
  sdk: { lang: "node", version: "0.0.0" },
  pod,
  instanceId: "a",
});

describe("refusedOrigin", () => {
  it("refuses an Origin header whatever its value", () => {
    for (const origin of [
      "http://evil.test",
      "null",
      "",
      "http://localhost:8080",
    ]) {
      expect(refusedOrigin({ origin }), origin).toBe(origin);
    }
    expect(refusedOrigin({ "sec-websocket-origin": "http://evil.test" })).toBe(
      "http://evil.test",
    );
  });

  it("accepts no Origin, or an Origin with the SDK header", () => {
    expect(refusedOrigin({})).toBeUndefined();
    expect(refusedOrigin({ "glasspod-sdk": "node" })).toBeUndefined();
    expect(
      refusedOrigin({ origin: "http://app.example", "glasspod-sdk": "node" }),
    ).toBeUndefined();
    // 값은 보지 않습니다.
    expect(
      refusedOrigin({ origin: "null", "glasspod-sdk": "" }),
    ).toBeUndefined();
  });
});

describe("/agent from a browser", () => {
  let server: Server;
  let agents: AgentRegistry;
  let verified: number;
  const clients: WebSocket[] = [];

  beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    agents = new AgentRegistry();
    verified = 0;
    const verifier: AgentVerifier = {
      method: "pod-ip",
      verify: (_request, done) => {
        verified += 1;
        done({ verified: true }, false);
        return () => {};
      },
    };
    server = createServer();
    attachAgentServer(
      server,
      loadConfig({}),
      agents,
      new AppStates(new MemoryStore(), fakeClock(1_000_000)),
      verifier,
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  });

  afterEach(() => {
    for (const client of clients.splice(0)) {
      client.terminate();
    }
    server.close();
    vi.restoreAllMocks();
  });

  // 접속해 hello를 보냅니다. 거절이면 HTTP 상태 코드를, 받아들이면 서버의 첫 메시지 type을 돌려줍니다.
  function connect(options: ClientOptions): Promise<number | string> {
    const { port } = server.address() as AddressInfo;
    const client = new WebSocket(
      `ws://127.0.0.1:${port}${AGENT_PATH}`,
      options,
    );
    clients.push(client);
    return new Promise((resolve, reject) => {
      client.on("unexpected-response", (request, response) => {
        response.resume();
        request.destroy();
        resolve(response.statusCode ?? 0);
      });
      client.on("open", () => client.send(hello));
      client.on("message", (data) =>
        resolve((JSON.parse(String(data)) as { type: string }).type),
      );
      client.on("error", reject);
    });
  }

  it("refuses the handshake before the pod is looked at", async () => {
    for (const origin of [
      "http://evil.test",
      "null",
      "",
      "http://127.0.0.1:8080",
    ]) {
      expect(await connect({ headers: { Origin: origin } }), origin).toBe(403);
    }
    // 핸드셰이크 버전 8은 Sec-WebSocket-Origin을 보냅니다.
    expect(
      await connect({ protocolVersion: 8, origin: "http://evil.test" }),
    ).toBe(403);
    expect(verified).toBe(0);
    expect(agents.get(pod)).toBeUndefined();
  });

  it("accepts a client without Origin", async () => {
    expect(await connect({})).toBe("welcome");
    expect(agents.get(pod)?.hello.instanceId).toBe("a");
  });

  it("accepts an SDK that has to send Origin", async () => {
    const headers = {
      Origin: "http://app.example",
      "Glasspod-Sdk": "node",
    };
    expect(await connect({ headers })).toBe("welcome");
  });

  it("logs each refused Origin once", async () => {
    const warn = vi.mocked(console.warn);
    for (const origin of ["http://a.test", "http://a.test", "http://b.test"]) {
      await connect({ headers: { Origin: origin } });
    }
    const lines = warn.mock.calls.map((call) => String(call[0]));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(
      "agent origin not allowed origin=http://a.test remote=127.0.0.1",
    );
    expect(lines[1]).toContain("origin=http://b.test");
  });
});
