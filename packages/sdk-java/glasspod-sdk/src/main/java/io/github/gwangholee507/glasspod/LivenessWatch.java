package io.github.gwangholee507.glasspod;

import java.util.function.LongSupplier;

/**
 * 응답 없는 연결(반쯤 열린 연결)을 알아챕니다(design.md 7.4). 서버 메시지가 heartbeat 주기의 3배 동안 없으면
 * 연결이 죽은 것으로 봅니다. 시각은 벽시계가 바뀌어도 흔들리지 않는 값(ms)을 씁니다.
 * 연결 하나의 SDK 스레드에서만 씁니다.
 */
final class LivenessWatch {
  static final int HEARTBEAT_MISSES = 3;
  static final long MIN_HEARTBEAT_INTERVAL_MS = 1000;
  static final long CHECK_MS = 1000;
  // 확인 타이머가 이보다 더 늦게 깨어나면 JVM이 멈췄던 것으로 보고 그 확인을 건너뜁니다.
  static final long LATE_CHECK_MS = 1000;

  enum Result {
    ALIVE,
    SKIPPED,
    DEAD
  }

  private final long timeoutMs;
  private final LongSupplier clock;
  private long lastReceived;
  private long lastCheck;

  LivenessWatch(long timeoutMs, LongSupplier clock) {
    this.timeoutMs = timeoutMs;
    this.clock = clock;
    this.lastReceived = clock.getAsLong();
    this.lastCheck = this.lastReceived;
  }

  static long timeoutFor(long heartbeatIntervalMs) {
    long interval = Math.max(heartbeatIntervalMs, MIN_HEARTBEAT_INTERVAL_MS);
    return Math.min(interval, Long.MAX_VALUE / HEARTBEAT_MISSES) * HEARTBEAT_MISSES;
  }

  /** 서버 메시지가 왔을 때 부릅니다. 종류는 상관없습니다. */
  void received() {
    lastReceived = clock.getAsLong();
  }

  /** 확인 타이머(CHECK_MS 간격)에서 부릅니다. */
  Result check() {
    long now = clock.getAsLong();
    long late = now - lastCheck - CHECK_MS;
    lastCheck = now;
    if (late > LATE_CHECK_MS) {
      return Result.SKIPPED;
    }
    return now - lastReceived > timeoutMs ? Result.DEAD : Result.ALIVE;
  }
}
