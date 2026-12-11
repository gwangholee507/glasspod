import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeStoreError, isDataError, WriteQueue } from "./write-queue.js";

// 부른 쪽이 끝내기 전까지 끝나지 않는 쓰기입니다.
function held() {
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  return { work: () => promise, finish, fail };
}

const refused = async (): Promise<void> => {
  throw Object.assign(new Error("connect ECONNREFUSED"), {
    code: "ECONNREFUSED",
  });
};

// 남긴 로그에서 시각을 뺀 줄들입니다.
function lines(): string[] {
  const calls = [
    ...vi.mocked(console.log).mock.calls,
    ...vi.mocked(console.warn).mock.calls,
  ];
  return calls.map((call) => String(call[0]).replace(/^\S+ /, ""));
}

describe("WriteQueue", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes one at a time in the order it was asked", async () => {
    const queue = new WriteQueue();
    const first = held();
    const done: string[] = [];
    const one = queue.write("metrics", async () => {
      await first.work();
      done.push("one");
    });
    const two = queue.write("metrics", async () => {
      done.push("two");
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(done).toEqual([]);

    first.finish();
    await Promise.all([one, two]);
    expect(done).toEqual(["one", "two"]);
  });

  it("starts again after it has been emptied", async () => {
    const queue = new WriteQueue();
    const done: number[] = [];
    await queue.write("metrics", async () => {
      done.push(1);
    });
    await queue.write("metrics", async () => {
      done.push(2);
    });
    expect(done).toEqual([1, 2]);
  });

  it("does not throw, and logs losing the database once and its return once", async () => {
    const queue = new WriteQueue();
    await queue.write("metrics", refused);
    await queue.write("events", refused);
    await queue.write("metrics", refused);
    expect(lines()).toEqual([
      'WARN  store unavailable detail="connect ECONNREFUSED"',
    ]);

    await queue.write("metrics", async () => {});
    await queue.write("metrics", async () => {});
    expect(lines()).toContain("INFO  store recovered lost=3");
    expect(lines()).toHaveLength(2);
  });

  it("drops new writes over the limit and reports them when it catches up", async () => {
    const queue = new WriteQueue(2);
    const first = held();
    const done: string[] = [];
    const write = (name: string) =>
      queue.write("metrics", async () => {
        done.push(name);
      });
    const blocked = queue.write("metrics", first.work);
    const second = write("second");
    await write("third");
    await write("fourth");
    expect(lines()).toEqual([
      'WARN  store unavailable detail="write queue full"',
    ]);

    first.finish();
    await Promise.all([blocked, second]);
    expect(done).toEqual(["second"]);
    expect(lines()).toContain("INFO  store recovered lost=2");
  });

  it("logs each record the database refuses without calling it an outage", async () => {
    const queue = new WriteQueue();
    const refusedValue = async (): Promise<void> => {
      throw Object.assign(new Error("value out of range"), { code: "22003" });
    };
    await queue.write("events", refusedValue);
    await queue.write("events", refusedValue);
    await queue.write("events", async () => {});
    expect(lines()).toEqual([
      'WARN  store write failed kind=events detail="value out of range"',
      'WARN  store write failed kind=events detail="value out of range"',
    ]);
  });

  it("runs other work in turn and passes its result and error on", async () => {
    const queue = new WriteQueue();
    const first = held();
    const done: string[] = [];
    void queue.write("metrics", async () => {
      await first.work();
      done.push("write");
    });
    const result = queue.run(async () => {
      done.push("run");
      return 7;
    });
    first.finish();
    await expect(result).resolves.toBe(7);
    expect(done).toEqual(["write", "run"]);
    await expect(queue.run(refused)).rejects.toThrow("ECONNREFUSED");
  });

  it("finishes pending writes on close and takes no new ones", async () => {
    const queue = new WriteQueue();
    const first = held();
    const done: string[] = [];
    void queue.write("metrics", async () => {
      await first.work();
      done.push("pending");
    });
    const closed = queue.close(1_000);
    await queue.write("metrics", async () => {
      done.push("late");
    });
    first.finish();
    await closed;
    expect(done).toEqual(["pending"]);
  });

  it("stops waiting on close after the time limit", async () => {
    const queue = new WriteQueue();
    void queue.write("metrics", held().work);
    await expect(queue.close(10)).resolves.toBeUndefined();
  });
});

describe("store errors", () => {
  it("tells refused values from connection problems by the error code", () => {
    expect(isDataError({ code: "22P05" })).toBe(true);
    expect(isDataError({ code: "23505" })).toBe(true);
    expect(isDataError({ code: "57P01" })).toBe(false);
    expect(isDataError({ code: "ECONNREFUSED" })).toBe(false);
    expect(isDataError(new Error("timeout"))).toBe(false);
    expect(isDataError(null)).toBe(false);
  });

  it("describes an error with an empty message by its code", () => {
    const error = Object.assign(new AggregateError([], ""), {
      code: "ECONNREFUSED",
    });
    expect(describeStoreError(error)).toBe("ECONNREFUSED");
  });
});
