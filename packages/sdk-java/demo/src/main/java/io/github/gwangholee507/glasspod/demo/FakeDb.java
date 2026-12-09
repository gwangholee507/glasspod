package io.github.gwangholee507.glasspod.demo;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ThreadLocalRandom;
import org.springframework.stereotype.Component;

/**
 * 가짜 DB입니다. 호출마다 10~30ms 기다리고, 시간 제한(1000ms)을 넘으면 그만큼 기다린 뒤 예외를 던집니다.
 * 느려짐은 지연을 더하고, 멈춤(hang)은 풀 때까지 시간 제한 없이 붙잡습니다.
 */
@Component
class FakeDb {
  static final long TIMEOUT_MS = 1000;
  private static final long BASE_MS = 10;
  private static final long JITTER_MS = 20;

  static class DbTimeoutException extends RuntimeException {
    DbTimeoutException() {
      super("DB timeout after " + TIMEOUT_MS + "ms");
    }
  }

  private volatile long extraDelayMs;
  // 멈춤이 켜져 있을 때만 있습니다. 풀면 기다리던 호출이 모두 이어집니다.
  private volatile CountDownLatch gate;

  void query() {
    try {
      CountDownLatch closed = gate;
      if (closed != null) {
        closed.await();
      }
      long latency = BASE_MS + ThreadLocalRandom.current().nextLong(JITTER_MS + 1) + extraDelayMs;
      if (latency > TIMEOUT_MS) {
        Thread.sleep(TIMEOUT_MS);
        throw new DbTimeoutException();
      }
      Thread.sleep(latency);
    } catch (InterruptedException interrupted) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException("query interrupted", interrupted);
    }
  }

  void slow(long delayMs) {
    extraDelayMs = delayMs;
  }

  synchronized void hang() {
    if (gate == null) {
      gate = new CountDownLatch(1);
    }
  }

  synchronized void release() {
    if (gate != null) {
      gate.countDown();
      gate = null;
    }
  }
}
