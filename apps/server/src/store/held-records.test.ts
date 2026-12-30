import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HeldRecords, RETRY_INTERVAL_MS } from "./held-records.js";

interface Item {
  id: string;
}

const refused = () =>
  Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
const badValue = () =>
  Object.assign(new Error("value out of range"), { code: "22003" });

// 쓴 기록을 모으는 가짜 DB입니다. down이면 닿지 못하고, refuses에 있는 id는 값 때문에 거절합니다.
function database(limit = 10) {
  const db = {
    down: false,
    refuses: new Set<string>(),
    tried: [] as string[],
    rows: [] as string[],
  };
  const records = new HeldRecords<Item>({
    kind: "actions",
    limit,
    write: async ({ id }) => {
      db.tried.push(id);
      if (db.down) {
        throw refused();
      }
      if (db.refuses.has(id)) {
        throw badValue();
      }
      db.rows.push(id);
    },
  });
  return { db, records };
}

const ids = (items: Item[]) => items.map((item) => item.id);

// 남긴 로그에서 시각을 뺀 줄들입니다.
function lines(): string[] {
  const calls = [
    ...vi.mocked(console.log).mock.calls,
    ...vi.mocked(console.warn).mock.calls,
  ];
  return calls.map((call) => String(call[0]).replace(/^\S+ /, ""));
}

describe("HeldRecords", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("writes straight away and holds nothing while the database answers", async () => {
    const { db, records } = database();
    await records.add({ id: "a" });
    expect(db.rows).toEqual(["a"]);
    expect(records.list()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(lines()).toEqual([]);
  });

  it("holds what it could not write and writes it once the database is back", async () => {
    const { db, records } = database();
    db.down = true;
    await records.add({ id: "a" });
    await records.add({ id: "b" });
    expect(ids(records.list())).toEqual(["a", "b"]);

    // 아직 끊겨 있으면 첫 기록에서 멈추고 계속 들고 있습니다.
    db.tried.length = 0;
    await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS);
    expect(db.tried).toEqual(["a"]);
    expect(ids(records.list())).toEqual(["a", "b"]);

    db.down = false;
    await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS);
    expect(db.rows).toEqual(["a", "b"]);
    expect(records.list()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(lines()).toEqual([
      "INFO  held records stored kind=actions stored=2 lost=0",
      'WARN  record held kind=actions held=1 detail="connect ECONNREFUSED"',
      'WARN  record held kind=actions held=2 detail="connect ECONNREFUSED"',
    ]);
  });

  it("throws when the database refuses the value, and does not hold it", async () => {
    const { db, records } = database();
    db.refuses.add("bad");
    await expect(records.add({ id: "bad" })).rejects.toThrow("out of range");
    expect(records.list()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up only the held record the database refuses", async () => {
    const { db, records } = database();
    db.down = true;
    for (const id of ["a", "bad", "c"]) {
      await records.add({ id });
    }
    db.down = false;
    db.refuses.add("bad");
    await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS);
    expect(db.rows).toEqual(["a", "c"]);
    expect(records.list()).toEqual([]);
    expect(lines()).toContain(
      'WARN  store write failed kind=actions detail="value out of range"',
    );
    expect(lines()).toContain(
      "INFO  held records stored kind=actions stored=2 lost=1",
    );
  });

  it("drops the oldest held record over the limit", async () => {
    const { db, records } = database(2);
    db.down = true;
    for (const id of ["a", "b", "c"]) {
      await records.add({ id });
    }
    expect(ids(records.list())).toEqual(["b", "c"]);
    db.down = false;
    await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS);
    expect(lines()).toContain(
      "INFO  held records stored kind=actions stored=2 lost=1",
    );
  });

  it("tries once more on close and reports what is lost", async () => {
    const back = database();
    back.db.down = true;
    await back.records.add({ id: "a" });
    back.db.down = false;
    await back.records.close(1_000);
    expect(back.db.rows).toEqual(["a"]);

    const gone = database();
    gone.db.down = true;
    await gone.records.add({ id: "b" });
    await gone.records.close(1_000);
    expect(lines()).toContain("WARN  held records lost kind=actions count=1");
    expect(vi.getTimerCount()).toBe(0);
    // 닫힌 뒤에는 다시 쓸 기회가 없으므로 들고 있지 않고 던집니다.
    await expect(gone.records.add({ id: "c" })).rejects.toThrow("ECONNREFUSED");
  });

  it("stops waiting on close after the time limit", async () => {
    let fail: (() => void) | undefined;
    let hang = false;
    const records = new HeldRecords<Item>({
      kind: "actions",
      limit: 10,
      write: () =>
        hang
          ? new Promise((_, reject) => {
              fail = () => reject(refused());
            })
          : Promise.reject(refused()),
    });
    await records.add({ id: "a" });
    hang = true;
    const closed = records.close(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    await closed;
    expect(lines()).toContain("WARN  held records lost kind=actions count=1");
    fail?.();
  });
});
