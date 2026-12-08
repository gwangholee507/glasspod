package io.github.gwangholee507.glasspod;

import java.util.function.DoubleSupplier;

/**
 * 재연결 간격입니다(design.md 7.4). 1초, 2초, 4초…로 늘려 30초까지 기다리고 0~1초 무작위 지연을 더합니다.
 * 무작위 지연은 서버가 재시작될 때 모든 Pod가 한꺼번에 몰려오지 않게 하려는 것입니다.
 */
final class Backoff {
  static final long BASE_DELAY_MS = 1000;
  static final long MAX_DELAY_MS = 30_000;
  static final long MAX_JITTER_MS = 1000;

  private Backoff() {}

  /** failures는 welcome을 받은 뒤로 연속해서 실패한 횟수(1부터), random은 0 이상 1 미만입니다. */
  static long reconnectDelay(int failures, DoubleSupplier random) {
    int exponent = Math.min(Math.max(0, failures - 1), 30);
    long base = Math.min(BASE_DELAY_MS << exponent, MAX_DELAY_MS);
    return base + (long) Math.floor(random.getAsDouble() * MAX_JITTER_MS);
  }
}
