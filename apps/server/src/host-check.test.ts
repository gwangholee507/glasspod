// Host 헤더 검사입니다(docs/guides/T37.md). 판단 표, 미들웨어의 로그, 실제 createApp 앞의 거절과 통과,
// 그리고 같은 서버의 /agent가 Host를 보지 않는 것(결정 4)을 봅니다.
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import type { Server } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  afterEach,
  beforeAll,
  afterAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { WebSocket } from "ws";
import { AGENT_PATH, attachAgentServer } from "./agent.js";
import { AgentRegistry } from "./agents.js";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { fakeClock } from "./fake-clock.js";
import {
  hostGuard,
  isAllowedHost,
  isHostName,
  parseHostHeader,
} from "./host-check.js";
import { AppStates } from "./pods.js";
import { MemoryStore } from "./store/memory.js";
import { loadWebFiles } from "./web.js";

const noExtra: ReadonlySet<string> = new Set();

// Host 값을 읽어 허용 여부를 봅니다. 읽지 못하면(모양이 틀리면) 거절입니다.
function allowed(host: string | undefined, extra: string[] = []): boolean {
  const parsed = parseHostHeader(host);
  return parsed !== undefined && isAllowedHost(parsed, new Set(extra));
}

describe("parseHostHeader", () => {
  it("reads names, ports and bracketed IPv6", () => {
    expect(parseHostHeader("localhost")).toEqual({
      name: "localhost",
      ip: false,
    });
    expect(parseHostHeader("LOCALHOST:8080")).toEqual({
      name: "localhost",
      ip: false,
    });
    expect(parseHostHeader("127.0.0.1:8080")).toEqual({
      name: "127.0.0.1",
      ip: true,
    });
    expect(parseHostHeader("[::1]:8080")).toEqual({ name: "::1", ip: true });
    expect(parseHostHeader("[::1]")).toEqual({ name: "::1", ip: true });
    expect(parseHostHeader("[::FFFF:127.0.0.1]")).toEqual({
      name: "::ffff:127.0.0.1",
      ip: true,
    });
    expect(parseHostHeader("Glasspod.Example:80")).toEqual({
      name: "glasspod.example",
      ip: false,
    });
  });

  it.each([
    undefined,
    "",
    "localhost.",
    "localhost:",
    "localhost:0",
    "localhost:65536",
    "localhost:99999",
    "localhost:80a",
    "localhost:8080:8080",
    "::1:8080",
    "::1",
    "[::1",
    "[::1]x",
    "[::1]:",
    "[::1]:99999",
    "[fe80::1%25eth0]",
    "[fe80::1%eth0]",
    "[not-an-ip]",
    "localhost@evil.test",
    "evil.test/path",
    "a b",
    "a..b",
    "-a.test",
    "a-.test",
    "a_b.test",
    "ｌocalhost",
    `${"a".repeat(64)}.test`,
    `${"a.".repeat(130)}test`,
  ])("rejects a malformed Host %j", (value) => {
    expect(parseHostHeader(value)).toBeUndefined();
  });
});

describe("isAllowedHost", () => {
  it("allows localhost and every IP address without settings", () => {
    for (const host of [
      "localhost",
      "LOCALHOST:8080",
      "localhost:18080",
      "127.0.0.1:8080",
      "[::1]:8080",
      "[::ffff:127.0.0.1]",
      "192.168.1.5",
      "10.1.0.7:8080",
      "[fd00::1]:8080",
    ]) {
      expect(allowed(host), host).toBe(true);
    }
  });

  it("rejects other names, even ones that look like localhost", () => {
    for (const host of [
      "evil.test",
      "evil.test:8080",
      "localhost.evil.com",
      "evil.localhost",
      "sub.localhost:8080",
      "127.1",
      "0x7f.1",
      "2130706433",
      "localhost.",
      undefined,
    ]) {
      expect(allowed(host), String(host)).toBe(false);
    }
  });

  it("allows names added by settings, exactly", () => {
    const extra = ["glasspod.example"];
    expect(allowed("glasspod.example:8080", extra)).toBe(true);
    expect(allowed("GLASSPOD.example", extra)).toBe(true);
    expect(allowed("evil.glasspod.example", extra)).toBe(false);
    expect(allowed("glasspod.example.evil.test", extra)).toBe(false);
    expect(allowed("glasspod.example.", extra)).toBe(false);
  });

  it("does not depend on the port", () => {
    expect(isAllowedHost({ name: "localhost", ip: false }, noExtra)).toBe(true);
    expect(allowed("evil.test:8080")).toBe(allowed("evil.test:80"));
  });
});

describe("isHostName", () => {
  it("takes lowercase DNS names only", () => {
    expect(isHostName("glasspod.example")).toBe(true);
    expect(isHostName("glasspod")).toBe(true);
    expect(isHostName("a-b.c-d.example")).toBe(true);
    for (const text of [
      "",
      "Glasspod.example",
      "example.com:8080",
      "*.example.com",
      "https://example.com",
      "example.com.",
      "a_b.example",
      " example.com",
    ]) {
      expect(isHostName(text), text).toBe(false);
    }
  });
});

describe("loadConfig allowed hosts", () => {
  it("is empty by default", () => {
    expect(loadConfig({}).allowedHosts).toEqual([]);
    expect(loadConfig({ GLASSPOD_ALLOWED_HOSTS: " " }).allowedHosts).toEqual(
      [],
    );
  });

  it("reads a comma-separated list, lowercased and without duplicates", () => {
    expect(
      loadConfig({
        GLASSPOD_ALLOWED_HOSTS:
          " Glasspod.Example , glasspod , glasspod.example ",
      }).allowedHosts,
    ).toEqual(["glasspod.example", "glasspod"]);
  });

  it("fails to start on a port, scheme, wildcard or empty entry", () => {
    for (const value of [
      "glasspod.example:8080",
      "https://glasspod.example",
      "*.example.com",
      "bad_name",
      "glasspod.example,",
      "a,,b",
      "glasspod.example.",
    ]) {
      expect(
        () => loadConfig({ GLASSPOD_ALLOWED_HOSTS: value }),
        value,
      ).toThrow(/GLASSPOD_ALLOWED_HOSTS/);
    }
  });
});

describe("hostGuard logging", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // 미들웨어를 요청 흉내로 부릅니다. next가 불렸는지와 응답 상태를 돌려줍니다.
  function call(guard: ReturnType<typeof hostGuard>, host: string | undefined) {
    let status: number | undefined;
    let body: unknown;
    let passed = false;
    const response = {
      set: () => response,
      status: (code: number) => {
        status = code;
        return response;
      },
      json: (value: unknown) => {
        body = value;
        return response;
      },
    };
    guard(
      { headers: { host }, socket: { remoteAddress: "127.0.0.1" } } as never,
      response as never,
      () => {
        passed = true;
      },
    );
    return { status, body, passed };
  }

  it("answers 403 with a body that names the fix", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const guard = hostGuard();
    expect(call(guard, "rebind.test:8080")).toEqual({
      status: 403,
      body: {
        error: "host-not-allowed",
        detail:
          'Host "rebind.test" is not allowed; add it to GLASSPOD_ALLOWED_HOSTS',
      },
      passed: false,
    });
    expect(call(guard, undefined).body).toEqual({
      error: "host-not-allowed",
      detail: "Host header is missing or malformed",
    });
    expect(call(guard, "localhost:8080").passed).toBe(true);
  });

  it("logs a host once, however many requests it sends", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const guard = hostGuard();
    for (let count = 0; count < 50; count += 1) {
      call(guard, "rebind.test:8080");
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain(
      "host not allowed host=rebind.test:8080 remote=127.0.0.1",
    );
  });

  it("stops logging after 20 different hosts and says so once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const guard = hostGuard();
    for (let count = 0; count < 100; count += 1) {
      call(guard, `h${count}.rebind.test`);
    }
    expect(warn).toHaveBeenCalledTimes(21);
    expect(String(warn.mock.calls[20]?.[0])).toContain(
      "further rejections are not logged",
    );
  });

  it("cannot be made to forge log fields through the Host value", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    call(hostGuard(), 'evil.test"\nINFO fake=1');
    const line = String(warn.mock.calls[0]?.[0]);
    expect(line.split("\n")).toHaveLength(1);
  });
});

// 실제 createApp 앞의 동작입니다. 검사에 걸린 요청은 의존성에 닿지 않고, 통과한 요청도 의존성이 필요 없는 경로만 부르므로
// 쓰지 않는 의존성은 비워 둡니다.
describe("createApp Host check", () => {
  let root: string;
  let servers: Server[] = [];

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "glasspod-host-"));
    await writeFile(
      path.join(root, "index.html"),
      "<!doctype html><title>g</title>",
    );
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    vi.restoreAllMocks();
  });

  async function start(allowedHosts: string[] = []): Promise<Server> {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = createApp({
      allowedHosts,
      web: loadWebFiles(root),
      metricsIntervalMs: 5000,
    } as never);
    const server = createServer(app);
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return server;
  }

  // node:http는 Host를 마음대로 정할 수 있습니다(fetch는 못 함).
  function send(
    server: Server,
    options: {
      method?: string;
      path: string;
      host?: string;
      body?: string;
    },
  ): Promise<{ status: number; text: string }> {
    const { port } = server.address() as AddressInfo;
    return new Promise((resolve, reject) => {
      const outgoing = request(
        {
          host: "127.0.0.1",
          port,
          method: options.method ?? "GET",
          path: options.path,
          headers: {
            ...(options.host === undefined ? {} : { Host: options.host }),
            ...(options.body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      outgoing.on("error", reject);
      outgoing.end(options.body);
    });
  }

  it("rejects an unlisted Host on every path but /health", async () => {
    const server = await start();
    const host = "rebind.test:8080";
    const targets = [
      { path: "/" },
      { path: "/pods/glasspod-demo/x" },
      { path: "/assets/missing.js" },
      { path: "/api/pods" },
      { path: "/api/stream" },
      { path: "/api/nope" },
      { path: "/api/pods/glasspod-demo/x/snapshot" },
      { path: "/api/actions", method: "POST", body: "{}" },
      { path: "/api/actions", method: "OPTIONS" },
      { path: "/agent" },
    ];
    for (const target of targets) {
      const reply = await send(server, { ...target, host });
      expect(reply.status, `${target.method ?? "GET"} ${target.path}`).toBe(
        403,
      );
      expect(JSON.parse(reply.text)).toMatchObject({
        error: "host-not-allowed",
      });
    }
  });

  it("answers /health for any Host", async () => {
    const server = await start();
    for (const host of ["rebind.test:8080", "10.1.0.7:8080", "localhost"]) {
      const reply = await send(server, { path: "/health", host });
      expect(reply.status, host).toBe(200);
      expect(JSON.parse(reply.text)).toEqual({ status: "ok" });
    }
  });

  it("lets localhost and IP addresses through, with any port", async () => {
    const server = await start();
    for (const host of [
      undefined,
      "localhost:8080",
      "LOCALHOST:18080",
      "127.0.0.1:8080",
      "[::1]:8080",
      "192.168.1.5",
      "10.1.0.7:8080",
    ]) {
      const api = await send(server, {
        path: "/api/nope",
        ...(host === undefined ? {} : { host }),
      });
      expect(api.status, String(host)).toBe(404);
      expect(JSON.parse(api.text)).toMatchObject({ error: "not-found" });
      const screen = await send(server, {
        path: "/pods/glasspod-demo/x",
        ...(host === undefined ? {} : { host }),
      });
      expect(screen.status, String(host)).toBe(200);
    }
  });

  it("lets a name through only when settings add it", async () => {
    const closed = await start();
    expect(
      (await send(closed, { path: "/api/nope", host: "glasspod.example:8080" }))
        .status,
    ).toBe(403);
    const open = await start(["glasspod.example"]);
    expect(
      (await send(open, { path: "/api/nope", host: "glasspod.example:8080" }))
        .status,
    ).toBe(404);
    expect(
      (await send(open, { path: "/api/nope", host: "evil.glasspod.example" }))
        .status,
    ).toBe(403);
  });

  it("rejects a request without a Host header (HTTP/1.0)", async () => {
    const server = await start();
    const { port } = server.address() as AddressInfo;
    const socket = connect(port, "127.0.0.1");
    await once(socket, "connect");
    socket.write("GET /api/nope HTTP/1.0\r\n\r\n");
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    await once(socket, "close");
    const text = Buffer.concat(chunks).toString("utf8");
    expect(text).toContain("403");
    expect(text).toContain("Host header is missing or malformed");
  });

  // 결정 4: /agent는 ws가 업그레이드로 먼저 받아 검사를 지나지 않습니다. 같은 서버에서 일반 요청은 막히고 WebSocket은 됩니다.
  it("does not look at Host on the /agent WebSocket", async () => {
    const server = await start();
    const agents = new AgentRegistry();
    const apps = new AppStates(new MemoryStore(), fakeClock(1_000_000));
    const agentServer = attachAgentServer(server, loadConfig({}), agents, apps);
    const { port } = server.address() as AddressInfo;
    const hello = JSON.stringify({
      type: "hello",
      seq: 0,
      ts: 1,
      protocol: 1,
      sdk: { lang: "node", version: "0.0.0" },
      pod: { namespace: "shop", name: "orders-1" },
      instanceId: "a",
    });

    expect(
      (await send(server, { path: "/api/nope", host: "evil.test:8080" }))
        .status,
    ).toBe(403);

    for (const host of [
      "evil.test:8080",
      "glasspod-server.glasspod.svc:8080",
    ]) {
      const client = new WebSocket(`ws://127.0.0.1:${port}${AGENT_PATH}`, {
        headers: { Host: host },
      });
      const received: unknown[] = [];
      client.on("message", (data) => received.push(JSON.parse(String(data))));
      await once(client, "open");
      client.send(hello);
      await vi.waitFor(() => expect(received).toHaveLength(1));
      expect(received[0], host).toMatchObject({ type: "welcome" });
      client.terminate();
    }
    agentServer.close();
  });
});
