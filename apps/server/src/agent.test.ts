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
import type { AgentVerifier, IdentityCheck } from "./identity.js";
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
let verdict: IdentityCheck;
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
  apps = new AppStates(new MemoryStore(), fakeClock(1_000_000));
  const verify: AgentVerifier = () => verdict;
  server = createServer();
  attachAgentServer(server, loadConfig({}), agents, apps, verify);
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
async function connect() {
  const { port } = server.address() as AddressInfo;
  const client = new WebSocket(`ws://127.0.0.1:${port}${AGENT_PATH}`);
  clients.push(client);
  const received: unknown[] = [];
  client.on("message", (data) => received.push(JSON.parse(String(data))));
  await once(client, "open");
  client.send(hello);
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
});
