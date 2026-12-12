// 신원 확인이 켜진 /agent입니다(docs/guides/T25.md). 확인되기 전의 연결과 거절한 연결이
// 연결 목록과 지금 상태에 닿지 않는지 실제 WebSocket으로 봅니다.
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { AGENT_PATH, attachAgentServer } from "./agent.js";
import { AgentRegistry } from "./agents.js";
import { loadConfig } from "./config.js";
import { fakeClock } from "./fake-clock.js";
import { awaitIdentity } from "./identity.js";
import type {
  AgentVerifier,
  IdentityCheck,
  IdentityRequest,
} from "./identity.js";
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

let server: Server;
let agents: AgentRegistry;
let apps: AppStates;
let store: MemoryStore;
let verdict: IdentityCheck;
let requests: IdentityRequest[];
const clients: WebSocket[] = [];

const notYet: IdentityCheck = {
  verified: false,
  reason: "pod-ip-mismatch",
  detail: "pod has no IP yet",
  mayChange: true,
};

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  agents = new AgentRegistry();
  store = new MemoryStore();
  apps = new AppStates(store, fakeClock(1_000_000));
  // 판단은 그때그때 verdict를 봅니다. 마지막에 받은 확인 요청은 requests에 남깁니다.
  requests = [];
  const verifier: AgentVerifier = {
    method: "token",
    verify: (request, done) => {
      requests.push(request);
      return awaitIdentity(() => verdict, done);
    },
  };
  server = createServer();
  attachAgentServer(server, loadConfig({}), agents, apps, verifier);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.terminate();
  }
  server.close();
  vi.restoreAllMocks();
});

// 연결해 hello를 보냅니다. received는 서버에서 받은 메시지입니다.
async function connect(text = hello) {
  const { port } = server.address() as AddressInfo;
  const client = new WebSocket(`ws://127.0.0.1:${port}${AGENT_PATH}`);
  clients.push(client);
  const received: unknown[] = [];
  client.on("message", (data) => received.push(JSON.parse(String(data))));
  await once(client, "open");
  client.send(text);
  return { client, received };
}

describe("agent identity", () => {
  it("does not register a rejected connection", async () => {
    verdict = {
      verified: false,
      reason: "cannot-verify",
      detail: "namespace is not watched",
      mayChange: false,
    };
    const { client, received } = await connect();
    const [code] = await once(client, "close");
    expect(code).toBe(1008);
    expect(received).toEqual([{ type: "reject", reason: "cannot-verify" }]);
    expect(agents.get(pod)).toBeUndefined();
    expect(apps.get(pod)).toBeUndefined();
  });

  it("registers only after the pod is verified", async () => {
    verdict = notYet;
    const { received } = await connect();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(received).toEqual([]);
    expect(agents.get(pod)).toBeUndefined();
    expect(apps.get(pod)).toBeUndefined();

    verdict = { verified: true };
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toMatchObject({ type: "welcome" });
    expect(agents.get(pod)?.hello.instanceId).toBe("a");
    expect(apps.get(pod)?.connected).toBe(true);
  });

  it("stops waiting when the connection closes first", async () => {
    verdict = notYet;
    const { client } = await connect();
    await new Promise((resolve) => setTimeout(resolve, 150));
    client.close();
    await once(client, "close");
    verdict = { verified: true };
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(agents.get(pod)).toBeUndefined();
    expect(apps.get(pod)).toBeUndefined();
  });

  it("hands the token to the verifier but keeps it out of the connection record", async () => {
    verdict = { verified: true };
    const text = JSON.stringify({ ...JSON.parse(hello), token: "t.o.k" });
    const { received } = await connect(text);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(requests).toMatchObject([{ pod, token: "t.o.k" }]);
    expect(JSON.stringify(agents.get(pod)?.hello)).not.toContain("t.o.k");
    expect(JSON.stringify(apps.get(pod))).not.toContain("t.o.k");
    // 서버 로그에도 토큰이 없습니다.
    const logged = [
      ...vi.mocked(console.log).mock.calls,
      ...vi.mocked(console.warn).mock.calls,
    ].flat();
    expect(JSON.stringify(logged)).not.toContain("t.o.k");
  });

  it("keeps the token of a second hello out of the records too", async () => {
    verdict = { verified: true };
    const withToken = JSON.stringify({
      ...JSON.parse(hello),
      seq: 1,
      token: "t.w.o",
    });
    const { client, received } = await connect(
      JSON.stringify({ ...JSON.parse(hello), token: "o.n.e" }),
    );
    await vi.waitFor(() => expect(received).toHaveLength(1));
    // welcome 뒤에 온 두 번째 hello는 decideHello를 지나지 않습니다. 경고만 남기고 seq만 봅니다.
    client.send(withToken);
    await vi.waitFor(() =>
      expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).toContain(
        "duplicate hello",
      ),
    );
    const records = await store.podRecords(pod, 0);
    const everything = JSON.stringify([
      agents.get(pod)?.hello,
      apps.get(pod),
      records,
      vi.mocked(console.log).mock.calls,
      vi.mocked(console.warn).mock.calls,
    ]);
    expect(everything).not.toContain("t.w.o");
    expect(everything).not.toContain("o.n.e");
  });

  it("logs the method that verified the pod", async () => {
    verdict = { verified: true };
    const { received } = await connect();
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).toContain(
      "verified=token",
    );
  });
});

describe("agent message fragments", () => {
  // hello 하나를 여러 조각으로 나눠 보냅니다.
  async function sendInFragments(count: number) {
    verdict = { verified: true };
    const { port } = server.address() as AddressInfo;
    const client = new WebSocket(`ws://127.0.0.1:${port}${AGENT_PATH}`);
    clients.push(client);
    const received: unknown[] = [];
    client.on("message", (data) => received.push(JSON.parse(String(data))));
    client.on("error", () => {});
    await once(client, "open");
    for (let i = 0; i < count; i++) {
      const fin = i === count - 1;
      // 마지막 조각에 남은 글자를 모두 담습니다.
      client.send(fin ? hello.slice(i) : hello.charAt(i), { fin });
    }
    return { client, received };
  }

  it("accepts a message split as much as the Java SDK splits 1MiB", async () => {
    const { received } = await sendInFragments(65);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toMatchObject({ type: "welcome" });
  });

  it("closes a connection that splits a message into too many pieces", async () => {
    const { client, received } = await sendInFragments(129);
    const [code] = await once(client, "close");
    expect(code).toBe(1008);
    expect(received).toEqual([]);
    expect(agents.get(pod)).toBeUndefined();
  });
});
