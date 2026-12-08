package io.github.gwangholee507.glasspod;

import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicLongArray;

/**
 * 응답 시간을 세는 고정 크기 히스토그램입니다. JDK에는 없고, SDK는 의존성을 두지 않습니다.
 * 2의 거듭제곱 구간을 128칸씩 나눠 상대 오차가 1% 안입니다. 값이 아무리 많아도 메모리가 늘지 않습니다.
 * 여러 요청 스레드가 record()를, SDK 스레드가 drain()을 부릅니다.
 */
final class Histogram {
  private static final int SUB_BITS = 7;
  private static final int SUB = 1 << SUB_BITS;
  // 마이크로초로 12일이 넘습니다.
  private static final long MAX_VALUE = 1L << 40;

  /** 지난 drain() 뒤의 값입니다. */
  record Summary(long count, long p50, long p99, long max) {}

  private final AtomicLongArray counts = new AtomicLongArray(index(MAX_VALUE) + 1);
  private final AtomicLong max = new AtomicLong();

  static int index(long value) {
    if (value < 2 * SUB) {
      return (int) value;
    }
    int shift = 63 - Long.numberOfLeadingZeros(value) - SUB_BITS;
    return shift * SUB + (int) (value >>> shift);
  }

  /** 그 칸에 들어가는 가장 큰 값입니다. */
  static long upperBound(int index) {
    if (index < 2 * SUB) {
      return index;
    }
    int shift = index / SUB - 1;
    long sub = index - (long) shift * SUB;
    return ((sub + 1) << shift) - 1;
  }

  void record(long value) {
    long clamped = Math.max(0, Math.min(value, MAX_VALUE));
    counts.incrementAndGet(index(clamped));
    max.accumulateAndGet(clamped, Math::max);
  }

  /** 지난 drain() 뒤의 요약을 돌려주고 비웁니다. 값이 없으면 null입니다. */
  Summary drain() {
    long[] taken = new long[counts.length()];
    long total = 0;
    for (int i = 0; i < taken.length; i++) {
      taken[i] = counts.get(i) == 0 ? 0 : counts.getAndSet(i, 0);
      total += taken[i];
    }
    long largest = max.getAndSet(0);
    if (total == 0) {
      return null;
    }
    return new Summary(
        total, percentile(taken, total, 50, largest), percentile(taken, total, 99, largest), largest);
  }

  private static long percentile(long[] counts, long total, int percent, long max) {
    long rank = (total * percent + 99) / 100;
    long seen = 0;
    for (int i = 0; i < counts.length; i++) {
      seen += counts[i];
      if (seen >= rank) {
        // 비우는 사이에 들어온 값 때문에 max가 작게 보여도 칸의 값보다 줄이지 않습니다.
        return max > 0 ? Math.min(upperBound(i), max) : upperBound(i);
      }
    }
    return max;
  }
}
