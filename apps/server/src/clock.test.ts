import { describe, expect, it, vi } from "vitest";
import { MAX_CLOCK_STEP_MS, createClock } from "./clock.js";

function setup() {
  const time = { wall: 1_000_000, monotonic: 5_000 };
  const onPause = vi.fn<(skippedMs: number) => void>();
  const clock = createClock({
    wall: () => time.wall,
    monotonic: () => time.monotonic,
    onPause,
  });
  return { time, onPause, clock };
}

describe("createClock", () => {
  it("measures durations with the monotonic clock, whatever the wall clock does", () => {
    const { time, onPause, clock } = setup();
    const start = clock.steady();
    time.wall += 326_000;
    time.monotonic += 1_000;
    expect(clock.wall()).toBe(1_326_000);
    expect(clock.steady() - start).toBe(1_000);
    time.wall -= 652_000;
    time.monotonic += 1_000;
    expect(clock.wall()).toBe(674_000);
    expect(clock.steady() - start).toBe(2_000);
    expect(onPause).not.toHaveBeenCalled();
  });

  it("does not count the time the server itself was paused", () => {
    const { time, onPause, clock } = setup();
    const start = clock.steady();
    // 딱 상한까지는 평소의 늦음입니다.
    time.monotonic += MAX_CLOCK_STEP_MS;
    expect(clock.steady() - start).toBe(MAX_CLOCK_STEP_MS);
    expect(onPause).not.toHaveBeenCalled();
    time.monotonic += MAX_CLOCK_STEP_MS + 20_000;
    expect(clock.steady() - start).toBe(2 * MAX_CLOCK_STEP_MS);
    expect(onPause).toHaveBeenCalledExactlyOnceWith(20_000);
    time.monotonic += 1_000;
    expect(clock.steady() - start).toBe(2 * MAX_CLOCK_STEP_MS + 1_000);
  });

  it("starts at the first read, so a slow server start is not a pause", () => {
    const { time, onPause, clock } = setup();
    time.monotonic += 60_000;
    clock.steady();
    expect(onPause).not.toHaveBeenCalled();
  });
});
