package io.github.gwangholee507.glasspod;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.LongSupplier;

/**
 * 같은 이벤트 묶기, 1분 한도, 연결이 없는 동안의 보관입니다(design.md 7.3, 7.4). 규칙은 Node SDK와 같습니다
 * (docs/guides/T06.md '묶는 규칙', docs/guides/T08.md '보관과 보내기').
 * 첫 건은 바로 보내고, 그 뒤 10초 동안 같은 이벤트는 세기만 했다가 창이 끝날 때 count로 한 건 보냅니다.
 * 연결이 없으면 보낼 차례가 된 것을 보관함에 넣고, 다시 연결되면 오래된 것부터 한도 안에서 보냅니다.
 * 앱의 여러 스레드와 SDK 스레드가 함께 부릅니다. 로그는 잠금을 푼 뒤에 남깁니다. 오류 로그를 Glasspod로 넘기는
 * appender를 앱이 두었다면, 잠금을 쥔 채 로그를 남길 때 두 스레드가 서로를 기다리게 됩니다.
 */
final class EventAggregator {
  static final long GROUP_WINDOW_MS = 10_000;
  static final long RATE_WINDOW_MS = 60_000;
  // 메시지마다 다른 이벤트가 쏟아져도 메모리가 늘지 않게 합니다.
  static final int MAX_GROUPS = 100;
  static final int MAX_HELD = 500;
  static final long CHECK_INTERVAL_MS = 1000;

  /** link()의 값입니다. SDK가 돌지 않으면 OFF(버림), 연결이 없으면 OFFLINE(보관), 그 밖에는 1분 한도입니다. */
  static final long OFF = -2;

  static final long OFFLINE = -1;

  /** 이벤트 하나를 보냅니다. ts는 일어난 시각입니다. 보냈으면 seq, 못 보냈으면 음수입니다. */
  interface Sender {
    long send(EventContent content, long ts, long count);
  }

  private static final class Group {
    long windowEnds;
    // 아직 보내지 않은 횟수와, 그 가운데 처음 일어난 것입니다.
    long pending;
    EventContent first;
    long firstTs;
  }

  /** 보낼 차례가 되었지만 연결이 없어 들고 있는 event입니다. */
  private record Held(EventContent content, long ts, long count) {}

  private enum Emit {
    SENT,
    HELD,
    DEFERRED,
    DROPPED
  }

  private final Sender sender;
  private final LongSupplier link;
  // 창과 한도는 벽시계가 바뀌어도 흔들리지 않는 시계로, ts는 벽시계로 잽니다.
  private final LongSupplier steadyMs;
  private final LongSupplier wallMs;
  private final Map<List<String>, Group> groups = new LinkedHashMap<>();
  private final ArrayDeque<Held> held = new ArrayDeque<>();
  private final ArrayDeque<Long> sentTimes = new ArrayDeque<>();
  private boolean limitWarned;
  private boolean zeroWarned;
  private boolean overflowWarned;
  private boolean heldOverflowWarned;
  // 잠금 안에서 모은 로그입니다.
  private final List<Runnable> logs = new ArrayList<>();

  EventAggregator(Sender sender, LongSupplier link, LongSupplier steadyMs, LongSupplier wallMs) {
    this.sender = sender;
    this.link = link;
    this.steadyMs = steadyMs;
    this.wallMs = wallMs;
  }

  synchronized int heldCount() {
    return held.size();
  }

  /** 이벤트가 일어났을 때 부릅니다. */
  void record(EventContent content) {
    locked(() -> recordLocked(content));
  }

  private void recordLocked(EventContent content) {
    long limit = link.getAsLong();
    if (limit == OFF) {
      debug("event dropped (not started) name=" + content.name());
      return;
    }
    // 서버가 한도를 0으로 정했으면 보내지도 세지도 않습니다.
    if (limit == 0) {
      if (zeroWarned) {
        debug("event dropped (limit 0) name=" + content.name());
      } else {
        zeroWarned = true;
        warn("event limit is 0 per minute from the server; events are not sent");
      }
      return;
    }
    long now = steadyMs.getAsLong();
    long ts = wallMs.getAsLong();
    List<String> key = content.key();
    Group group = groups.get(key);
    if (group != null) {
      group.pending++;
      if (group.first == null) {
        group.first = content;
        group.firstTs = ts;
      }
      return;
    }
    if (groups.size() >= MAX_GROUPS) {
      String message =
          "event dropped: \"" + content.name() + "\": more than " + MAX_GROUPS
              + " different events are being grouped";
      if (overflowWarned) {
        debug(message);
      } else {
        overflowWarned = true;
        warn(message);
      }
      return;
    }
    Group created = new Group();
    created.windowEnds = now + GROUP_WINDOW_MS;
    groups.put(key, created);
    // 첫 건은 바로 보냅니다(연결이 없으면 보관). 한도에 걸리면 세어 두었다가 나중에 묶어 보냅니다.
    if (emit(content, ts, 1) == Emit.DEFERRED) {
      created.pending = 1;
      created.first = content;
      created.firstTs = ts;
    }
  }

  /** 연결되면(welcome) 부릅니다. 남은 것은 check()가 이어서 보냅니다. */
  void connected() {
    locked(
        () -> {
          heldOverflowWarned = false;
          if (!held.isEmpty()) {
            debug("sending held events held=" + held.size());
            drain();
          }
        });
  }

  /** 세던 것과 보관분을 모두 버립니다. stop()에서 부릅니다. */
  synchronized void reset() {
    groups.clear();
    held.clear();
    heldOverflowWarned = false;
  }

  /** CHECK_INTERVAL_MS마다 부릅니다. 보관분을 보내고, 창이 끝난 묶음을 보냅니다. */
  void check() {
    locked(this::checkLocked);
  }

  private void checkLocked() {
    drain();
    long now = steadyMs.getAsLong();
    for (Iterator<Group> iterator = groups.values().iterator(); iterator.hasNext(); ) {
      Group group = iterator.next();
      if (now < group.windowEnds) {
        continue;
      }
      // 창 동안 더 일어나지 않았으면 잊습니다. 다음에 일어나면 다시 첫 건으로 바로 보냅니다.
      if (group.pending == 0 || group.first == null) {
        iterator.remove();
        continue;
      }
      Emit result = emit(group.first, group.firstTs, group.pending);
      if (result == Emit.DEFERRED) {
        continue;
      }
      if (result == Emit.DROPPED) {
        iterator.remove();
        continue;
      }
      // 계속 쏟아져도 같은 이벤트는 10초에 한 건입니다.
      group.pending = 0;
      group.first = null;
      group.windowEnds = now + GROUP_WINDOW_MS;
    }
  }

  private Emit emit(EventContent content, long ts, long count) {
    long limit = link.getAsLong();
    if (limit == OFF || limit == 0) {
      debug("event dropped name=" + content.name() + " count=" + count);
      return Emit.DROPPED;
    }
    if (limit == OFFLINE) {
      hold(content, ts, count);
      return Emit.HELD;
    }
    // 보관분이 남아 있으면 그것부터 보냅니다. 새 것은 묶음에서 기다립니다.
    if (!held.isEmpty() || !hasRoom(limit)) {
      return Emit.DEFERRED;
    }
    long seq = sender.send(content, ts, count);
    if (seq < 0) {
      hold(content, ts, count);
      return Emit.HELD;
    }
    sentTimes.addLast(steadyMs.getAsLong());
    debug("event sent seq=" + seq + " name=" + content.name() + " count=" + count);
    return Emit.SENT;
  }

  private void hold(EventContent content, long ts, long count) {
    if (held.size() >= MAX_HELD) {
      held.removeFirst();
      if (!heldOverflowWarned) {
        heldOverflowWarned = true;
        warn(
            "event buffer full (" + MAX_HELD + " events while disconnected); dropping the oldest");
      }
    }
    held.addLast(new Held(content, ts, count));
    debug("event held (not connected) name=" + content.name() + " held=" + held.size());
  }

  private void drain() {
    long limit = link.getAsLong();
    if (limit == OFF || limit == OFFLINE || held.isEmpty()) {
      return;
    }
    if (limit == 0) {
      debug("held events dropped (limit 0) held=" + held.size());
      held.clear();
      return;
    }
    while (!held.isEmpty() && hasRoom(limit)) {
      Held item = held.peekFirst();
      long seq = sender.send(item.content(), item.ts(), item.count());
      if (seq < 0) {
        return;
      }
      held.removeFirst();
      sentTimes.addLast(steadyMs.getAsLong());
      debug("held event sent seq=" + seq + " name=" + item.content().name());
    }
  }

  // 최근 1분 동안 보낸 수가 한도보다 적은지 봅니다. 처음 한도에 걸릴 때 경고합니다.
  private boolean hasRoom(long limit) {
    long since = steadyMs.getAsLong() - RATE_WINDOW_MS;
    while (!sentTimes.isEmpty() && sentTimes.peekFirst() <= since) {
      sentTimes.removeFirst();
    }
    if (sentTimes.size() < limit) {
      return true;
    }
    if (!limitWarned) {
      limitWarned = true;
      warn(
          "event limit reached (" + limit
              + " per minute from the server); events are grouped and sent later");
    }
    return false;
  }

  private void locked(Runnable action) {
    List<Runnable> pending;
    synchronized (this) {
      action.run();
      pending = logs.isEmpty() ? List.of() : new ArrayList<>(logs);
      logs.clear();
    }
    pending.forEach(Runnable::run);
  }

  private void warn(String message) {
    logs.add(() -> Log.warn(message));
  }

  private void debug(String message) {
    logs.add(() -> Log.debug(() -> message));
  }
}
