// hello에 ServiceAccount 토큰을 싣는 순서를 가짜 WebSocket으로 봅니다(docs/guides/T30.md 결정 6, 7).
// 서버와의 실제 연결은 클러스터에서 확인합니다.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connection } from "./connection.js";
import type { ConnectionOptions } from "./connection.js";

type Listener = (event: Record<string, unknown>) => void;

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeSocket[] = [];

  readyState = FakeSocket.CONNECTING;
  readonly sent: string[] = [];
  private readonly listeners = new Map<string, Listener[]>();

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(text: string): void {
    this.sent.push(text);
  }

  close(): void {
    this.readyState = FakeSocket.CLOSED;
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    for (const listener of this.listeners.get("open") ?? []) {
      listener({});
    }
  }
}

// 비동기 읽기가 끝나 hello가 나가도록 마이크로태스크를 비웁니다.
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
}

function hellos(socket: FakeSocket): Array<Record<string, unknown>> {
  return socket.sent.map((text) => JSON.parse(text) as Record<string, unknown>);
}

let seq = 0;
const connections: Connection[] = [];

function connect(extra: Partial<ConnectionOptions> = {}): Connection {
  const connection = new Connection({
    serverUrl: "ws://glasspod.test/agent",
    pod: { namespace: "shop", name: "orders-1" },
    instanceId: "i-1",
    nextSeq: () => seq++,
    ...extra,
  });
  connections.push(connection);
  connection.start();
  return connection;
}

beforeEach(() => {
  seq = 0;
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  for (const connection of connections.splice(0)) {
    connection.stop();
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("hello token", () => {
  it("sends hello without a token when no token reader is set", () => {
    connect();
    const socket = FakeSocket.instances[0]!;
    socket.open();
    const [hello] = hellos(socket);
    expect(hello).toMatchObject({ type: "hello", seq: 0 });
    expect(hello).not.toHaveProperty("token");
  });

  it("sends the token the reader returns", async () => {
    connect({ readToken: async () => "a.b.c" });
    const socket = FakeSocket.instances[0]!;
    socket.open();
    // 읽는 동안에는 hello가 나가지 않습니다.
    expect(socket.sent).toHaveLength(0);
    await settle();
    expect(hellos(socket)[0]).toMatchObject({ type: "hello", token: "a.b.c" });
  });

  it("reads the token again for every connection", async () => {
    let value = "first.token.value";
    const connection = connect({ readToken: async () => value });
    FakeSocket.instances[0]!.open();
    await settle();
    expect(hellos(FakeSocket.instances[0]!)[0]).toMatchObject({
      token: "first.token.value",
    });
    connection.stop();

    value = "second.token.value";
    connect({ readToken: async () => value });
    FakeSocket.instances[1]!.open();
    await settle();
    expect(hellos(FakeSocket.instances[1]!)[0]).toMatchObject({
      token: "second.token.value",
    });
  });

  it("sends hello without a token when the reader has none", async () => {
    connect({ readToken: async () => undefined });
    const socket = FakeSocket.instances[0]!;
    socket.open();
    await settle();
    expect(hellos(socket)[0]).not.toHaveProperty("token");
  });

  it("still sends hello when the reader throws", async () => {
    connect({
      readToken: () => {
        throw new Error("boom");
      },
    });
    const socket = FakeSocket.instances[0]!;
    socket.open();
    await settle();
    expect(hellos(socket)[0]).toMatchObject({ type: "hello" });
    expect(hellos(socket)[0]).not.toHaveProperty("token");
  });

  it("does not send hello when the connection stopped while the token was read", async () => {
    let finish: (token: string) => void = () => {};
    const connection = connect({
      readToken: () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    });
    const socket = FakeSocket.instances[0]!;
    socket.open();
    connection.stop();
    finish("late.token.value");
    await settle();
    expect(socket.sent).toHaveLength(0);
    // 버려진 읽기가 seq를 쓰지 않습니다.
    expect(seq).toBe(0);
  });
});
