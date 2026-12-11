// PostgreSQL 저장소 테스트입니다. DB가 필요하므로 GLASSPOD_TEST_DATABASE_URL이 있을 때만 돕니다(docs/guides/T32.md 결정 19).
// 테스트마다 새 schema를 만들어 쓰고, 끝나면 지웁니다.
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeStoreContract } from "./contract.test.shared.js";
import { describeDatabase, PostgresStore } from "./postgres.js";
import type { EventRecord } from "./store.js";

const url = process.env.GLASSPOD_TEST_DATABASE_URL;

const POD = { namespace: "shop", name: "orders-1" };

const opened: PostgresStore[] = [];
const schemas: string[] = [];

async function admin(sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

// 새 schema를 만들고, 그 안에 테이블을 두는 접속 주소를 돌려줍니다.
async function freshSchema(): Promise<string> {
  const schema = `glasspod_test_${randomUUID().replaceAll("-", "")}`;
  await admin(`CREATE SCHEMA ${schema}`);
  schemas.push(schema);
  const scoped = new URL(url as string);
  scoped.searchParams.set("options", `-c search_path=${schema}`);
  return scoped.toString();
}

async function open(databaseUrl: string): Promise<PostgresStore> {
  const store = await PostgresStore.connect(databaseUrl);
  opened.push(store);
  return store;
}

function event(message: string, data?: Record<string, unknown>): EventRecord {
  return {
    pod: POD,
    instanceId: "a",
    seq: 1,
    ts: 1_000,
    receivedAt: 1_000,
    level: "error",
    name: "app.x",
    message,
    count: 1,
    ...(data === undefined ? {} : { data }),
  };
}

describe("describeDatabase", () => {
  it("leaves the user and password out", () => {
    expect(
      describeDatabase("postgres://someone:secret@db.internal:5433/glasspod"),
    ).toEqual({ host: "db.internal:5433", database: "glasspod" });
  });
});

describe("PostgresStore without a database", () => {
  it("fails to connect when nothing is listening", async () => {
    await expect(
      PostgresStore.connect("postgres://nobody:nothing@127.0.0.1:1/none"),
    ).rejects.toThrow();
  });
});

// 상한까지 넣는 테스트는 기록 수천 건을 하나씩 넣습니다.
describe.skipIf(url === undefined)("PostgresStore", { timeout: 60_000 }, () => {
  afterEach(async () => {
    await Promise.all(opened.splice(0).map((store) => store.close()));
    for (const schema of schemas.splice(0)) {
      await admin(`DROP SCHEMA ${schema} CASCADE`);
    }
  });

  describeStoreContract("PostgresStore", async () => open(await freshSchema()));

  it("keeps records after the store is opened again", async () => {
    const databaseUrl = await freshSchema();
    const before = await open(databaseUrl);
    await before.addEvent(event("before the restart"));
    await before.addAction({
      id: "a-1",
      action: "restart-pod",
      target: { kind: "pod", ...POD, uid: "u" },
      actor: { kind: "user" },
      requestedAt: 1_000,
      finishedAt: 1_005,
      result: "succeeded",
    });
    await before.close();

    const after = await open(databaseUrl);
    const { events } = await after.podRecords(POD, 0);
    expect(events.map((record) => record.message)).toEqual([
      "before the restart",
    ]);
    expect((await after.actions()).map((record) => record.id)).toEqual(["a-1"]);
  });

  it("writes what is still waiting before it closes", async () => {
    const databaseUrl = await freshSchema();
    const before = await open(databaseUrl);
    for (let index = 0; index < 20; index += 1) {
      void before.addEvent(event(`waiting ${index}`));
    }
    await before.close();

    const after = await open(databaseUrl);
    expect((await after.podRecords(POD, 0)).events).toHaveLength(20);
  });

  it("stores text that jsonb would refuse", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = await open(await freshSchema());
    // NUL 문자와, 그림 문자가 반으로 잘려 남은 짝 없는 surrogate입니다.
    await store.addEvent(
      event("nul\u0000 and half \ud83d", { "key\u0000": "value\udc00" }),
    );

    const [stored] = (await store.podRecords(POD, 0)).events;
    expect(stored?.message).toBe("nul and half �");
    expect(stored?.data).toEqual({ key: "value�" });
    expect(warn).not.toHaveBeenCalled();
  });

  it("starts twice on the same tables", async () => {
    const databaseUrl = await freshSchema();
    await open(databaseUrl);
    await expect(open(databaseUrl)).resolves.toBeInstanceOf(PostgresStore);
  });
});
