// PostgreSQL 저장소 테스트입니다. DB가 필요하므로 GLASSPOD_TEST_DATABASE_URL이 있을 때만 돕니다(docs/guides/T32.md 결정 19).
// 테스트마다 새 schema를 만들어 쓰고, 끝나면 지웁니다.
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeStoreContract } from "./contract.test.shared.js";
import { describeDatabase, PostgresStore } from "./postgres.js";
import type { ActionRecord, EventRecord, RuleFiringRecord } from "./store.js";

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

function action(id: string, requestedAt = 1_000): ActionRecord {
  return {
    id,
    action: "restart-pod",
    target: { kind: "pod", ...POD, uid: "u" },
    actor: { kind: "user" },
    requestedAt,
    finishedAt: requestedAt + 5,
    result: "succeeded",
  };
}

function firing(id: string, at = 1_000): RuleFiringRecord {
  return {
    id,
    rule: "stalled-restart",
    mode: "notify",
    at,
    action: "restart-pod",
    target: { kind: "pod", ...POD, uid: "u" },
    pod: POD,
    deployment: "orders",
    conditions: [],
    outcome: "notified",
  };
}

const idsOf = (records: { id: string }[]) => records.map(({ id }) => id);

// T32가 만들던 조치·규칙 테이블입니다. id 인덱스가 없습니다.
const T32_TABLES = `
CREATE TABLE glasspod_actions (
  seq bigserial PRIMARY KEY,
  namespace text NOT NULL,
  pod text,
  requested_at bigint NOT NULL,
  body jsonb NOT NULL
);
CREATE TABLE glasspod_rule_firings (
  seq bigserial PRIMARY KEY,
  namespace text NOT NULL,
  pod_namespace text NOT NULL,
  pod text NOT NULL,
  at bigint NOT NULL,
  body jsonb NOT NULL
);`;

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
    await before.addAction(action("a-1"));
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

  // 저장은 됐는데 응답을 놓치면 같은 기록을 다시 씁니다(docs/guides/T60.md 결정 2).
  it("keeps one row when the same action or firing is written again", async () => {
    const store = await open(await freshSchema());
    for (let index = 0; index < 2; index += 1) {
      await store.addAction(action("a-1"));
      await store.addRuleFiring(firing("f-1"));
    }
    expect(await store.stats()).toMatchObject({ actions: 1, ruleFirings: 1 });
  });

  it("opens tables made before the id indexes and keeps their rows", async () => {
    const databaseUrl = await freshSchema();
    const schema = schemas.at(-1) as string;
    await admin(`SET search_path = ${schema}; ${T32_TABLES}
      INSERT INTO glasspod_actions (namespace, pod, requested_at, body)
      VALUES ('shop', 'orders-1', 1000, '${JSON.stringify(action("old"))}');
      INSERT INTO glasspod_rule_firings (namespace, pod_namespace, pod, at, body)
      VALUES ('shop', 'shop', 'orders-1', 1000, '${JSON.stringify(firing("old"))}');`);

    const store = await open(databaseUrl);
    await store.addAction(action("old"));
    await store.addAction(action("new", 2_000));
    await store.addRuleFiring(firing("old"));
    expect(idsOf(await store.actions())).toEqual(["old", "new"]);
    expect(idsOf(await store.ruleFirings())).toEqual(["old"]);
    expect(await store.stats()).toMatchObject({ actions: 2, ruleFirings: 1 });
  });

  it("shows and later stores the actions and firings it could not write", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const databaseUrl = await freshSchema();
    const schema = schemas.at(-1) as string;
    const before = await open(databaseUrl);
    await before.addAction(action("a-1", 1_000));
    await before.addAction(action("a-3", 3_000));

    // 테이블을 잠깐 치워 쓰기가 실패하게 합니다(값 문제가 아닌 오류).
    const rename = (table: string, to: string) =>
      admin(`ALTER TABLE ${schema}.${table} RENAME TO ${to}`);
    await rename("glasspod_actions", "away_actions");
    await rename("glasspod_rule_firings", "away_firings");
    await before.addAction(action("a-2", 2_000));
    await before.addRuleFiring(firing("f-1"));
    await expect(before.actions()).rejects.toThrow();

    await rename("away_actions", "glasspod_actions");
    await rename("away_firings", "glasspod_rule_firings");
    // 아직 다시 쓰기 전입니다. DB의 것과 합쳐 시각 순으로 보여 줍니다.
    expect((await before.stats()).actions).toBe(2);
    expect(idsOf(await before.actions())).toEqual(["a-1", "a-2", "a-3"]);
    expect(idsOf(await before.actions({ pod: POD }))).toHaveLength(3);
    expect(idsOf(await before.actions({ namespace: "pay" }))).toEqual([]);
    expect(idsOf(await before.ruleFirings())).toEqual(["f-1"]);

    await before.close();
    const after = await open(databaseUrl);
    expect(idsOf(await after.actions())).toEqual(["a-1", "a-2", "a-3"]);
    expect(idsOf(await after.ruleFirings())).toEqual(["f-1"]);
  });

  it("starts twice on the same tables", async () => {
    const databaseUrl = await freshSchema();
    await open(databaseUrl);
    await expect(open(databaseUrl)).resolves.toBeInstanceOf(PostgresStore);
  });
});
