package io.github.gwangholee507.glasspod;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;

class EventAggregatorTest {
  private record Sent(String name, long ts, long count) {}

  private final List<Sent> sent = new ArrayList<>();
  private final AtomicLong now = new AtomicLong(1_000_000);
  private long link = 120;
  private final EventAggregator events =
      new EventAggregator(
          (content, ts, count) -> {
            sent.add(new Sent(content.name(), ts, count));
            return sent.size();
          },
          () -> link,
          now::get,
          now::get);

  private static EventContent named(String name) {
    return new EventContent(EventLevel.ERROR, name, "boom", null, null);
  }

  private void pass(long ms) {
    now.addAndGet(ms);
    events.check();
  }

  @Test
  void sendsTheFirstAtOnceAndGroupsTheRest() {
    events.record(named("app.a"));
    for (int i = 0; i < 5; i++) {
      pass(100);
      events.record(named("app.a"));
    }
    assertThat(sent).containsExactly(new Sent("app.a", 1_000_000, 1));

    pass(EventAggregator.GROUP_WINDOW_MS);
    // ts는 묶음에서 처음 일어난 시각입니다.
    assertThat(sent).element(1).isEqualTo(new Sent("app.a", 1_000_100, 5));

    // 한 창 동안 조용하면 잊고, 다음 것은 다시 바로 보냅니다.
    pass(EventAggregator.GROUP_WINDOW_MS);
    events.record(named("app.a"));
    assertThat(sent).hasSize(3).element(2).extracting(Sent::count).isEqualTo(1L);
  }

  @Test
  void keepsTheServerLimitPerMinute() {
    link = 2;
    events.record(named("app.a"));
    events.record(named("app.b"));
    events.record(named("app.c"));
    assertThat(sent).extracting(Sent::name).containsExactly("app.a", "app.b");

    pass(EventAggregator.GROUP_WINDOW_MS);
    assertThat(sent).hasSize(2);

    pass(EventAggregator.RATE_WINDOW_MS);
    assertThat(sent).extracting(Sent::name, Sent::count).element(2).isEqualTo(tuple("app.c", 1L));
  }

  @Test
  void holdsWhileDisconnectedAndSendsWithTheOriginalTime() {
    link = EventAggregator.OFFLINE;
    for (int i = 0; i < EventAggregator.MAX_GROUPS; i++) {
      events.record(named("app.n" + i));
      now.addAndGet(1);
    }
    assertThat(sent).isEmpty();
    assertThat(events.heldCount()).isEqualTo(EventAggregator.MAX_GROUPS);

    link = 1000;
    pass(5000);
    assertThat(sent).hasSize(EventAggregator.MAX_GROUPS);
    assertThat(sent.get(0)).isEqualTo(new Sent("app.n0", 1_000_000, 1));
    assertThat(events.heldCount()).isZero();
  }

  @Test
  void dropsTheOldestWhenTheBufferIsFull() {
    link = EventAggregator.OFFLINE;
    for (int i = 0; i < EventAggregator.MAX_HELD + 10; i++) {
      events.record(named("app.n" + i));
      // 묶음을 비워 가며 서로 다른 것을 넣습니다.
      pass(EventAggregator.GROUP_WINDOW_MS);
    }
    assertThat(events.heldCount()).isEqualTo(EventAggregator.MAX_HELD);

    link = 1000;
    events.connected();
    assertThat(sent.get(0).name()).isEqualTo("app.n10");
  }

  @Test
  void dropsWhenNotStartedOrTheLimitIsZero() {
    link = EventAggregator.OFF;
    events.record(named("app.a"));
    link = 0;
    events.record(named("app.a"));
    link = 10;
    pass(EventAggregator.GROUP_WINDOW_MS);

    assertThat(sent).isEmpty();
  }
}
