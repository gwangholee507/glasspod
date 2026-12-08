package io.github.gwangholee507.glasspod;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;

class TimingTest {
  @Test
  void reconnectDelayDoublesUpToThirtySeconds() {
    assertThat(Backoff.reconnectDelay(1, () -> 0)).isEqualTo(1000);
    assertThat(Backoff.reconnectDelay(2, () -> 0)).isEqualTo(2000);
    assertThat(Backoff.reconnectDelay(5, () -> 0)).isEqualTo(16_000);
    assertThat(Backoff.reconnectDelay(6, () -> 0)).isEqualTo(30_000);
    assertThat(Backoff.reconnectDelay(1_000_000, () -> 0.9999)).isEqualTo(30_999);
  }

  @Test
  void connectionIsDeadAfterThreeMissedHeartbeats() {
    AtomicLong now = new AtomicLong();
    LivenessWatch watch = new LivenessWatch(LivenessWatch.timeoutFor(15_000), now::get);
    for (int second = 1; second <= 45; second++) {
      now.set(second * 1000L);
      assertThat(watch.check()).isEqualTo(LivenessWatch.Result.ALIVE);
    }
    now.set(46_000);
    assertThat(watch.check()).isEqualTo(LivenessWatch.Result.DEAD);
    watch.received();
    now.set(47_000);
    assertThat(watch.check()).isEqualTo(LivenessWatch.Result.ALIVE);
    // JVM이 멈췄던 뒤에는 밀린 메시지를 읽기 전일 수 있어 판단하지 않습니다.
    now.set(147_000);
    assertThat(watch.check()).isEqualTo(LivenessWatch.Result.SKIPPED);
    assertThat(LivenessWatch.timeoutFor(10)).isEqualTo(3000);
  }

  @Test
  void histogramPercentilesAreWithinOnePercent() {
    Histogram histogram = new Histogram();
    assertThat(histogram.drain()).isNull();
    for (int value = 1; value <= 100_000; value++) {
      histogram.record(value);
    }
    Histogram.Summary summary = histogram.drain();

    assertThat(summary.count()).isEqualTo(100_000);
    assertThat(summary.p50()).isBetween(50_000L, 50_500L);
    assertThat(summary.p99()).isBetween(99_000L, 99_990L);
    assertThat(summary.max()).isEqualTo(100_000);
    assertThat(histogram.drain()).isNull();
  }

  @Test
  void histogramBucketsCoverEveryValue() {
    long previous = -1;
    for (int index = 0; index <= Histogram.index(1L << 40); index++) {
      long upper = Histogram.upperBound(index);
      assertThat(Histogram.index(previous + 1)).isEqualTo(index);
      assertThat(Histogram.index(upper)).isEqualTo(index);
      previous = upper;
    }
  }
}
