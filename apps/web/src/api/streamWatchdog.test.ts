import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STREAM_PING_INTERVAL_MS,
  STREAM_STALL_LIMIT_MS,
  createStreamWatchdog,
} from "./streamWatchdog.js";

describe("createStreamWatchdog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives up after three missed pings", () => {
    expect(STREAM_STALL_LIMIT_MS).toBe(3 * STREAM_PING_INTERVAL_MS);
    const onStall = vi.fn();
    const watchdog = createStreamWatchdog(onStall);
    watchdog.touch();
    vi.advanceTimersByTime(STREAM_STALL_LIMIT_MS - 1);
    expect(onStall).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onStall).toHaveBeenCalledTimes(1);
  });

  it("starts counting again on every touch", () => {
    const onStall = vi.fn();
    const watchdog = createStreamWatchdog(onStall, 1_000);
    watchdog.touch();
    vi.advanceTimersByTime(900);
    watchdog.touch();
    vi.advanceTimersByTime(900);
    expect(onStall).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(onStall).toHaveBeenCalledTimes(1);
  });

  it("calls onStall once and then rests until touched again", () => {
    const onStall = vi.fn();
    const watchdog = createStreamWatchdog(onStall, 1_000);
    watchdog.touch();
    vi.advanceTimersByTime(10_000);
    expect(onStall).toHaveBeenCalledTimes(1);
    watchdog.touch();
    vi.advanceTimersByTime(1_000);
    expect(onStall).toHaveBeenCalledTimes(2);
  });

  it("does nothing before the first touch or after stop", () => {
    const onStall = vi.fn();
    const watchdog = createStreamWatchdog(onStall, 1_000);
    vi.advanceTimersByTime(5_000);
    watchdog.touch();
    watchdog.stop();
    vi.advanceTimersByTime(5_000);
    expect(onStall).not.toHaveBeenCalled();
    // 멈춘 뒤에 다시 touch하면 다시 지킵니다.
    watchdog.touch();
    vi.advanceTimersByTime(1_000);
    expect(onStall).toHaveBeenCalledTimes(1);
  });
});
