package io.github.gwangholee507.glasspod;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.DoubleAdder;
import java.util.function.Supplier;
import java.util.regex.Pattern;

/**
 * 개발자가 등록하는 app.* 지표입니다(design.md 5.1, 7.3). gauge는 보낼 때마다 콜백을 불러 지금 값을 읽고,
 * counter는 SDK가 누적값을 들고 있습니다. 등록 실수와 콜백 문제는 경고만 남기고 앱으로 예외를 던지지 않습니다.
 */
final class Registry {
  /** 개발자가 정하는 이벤트 이름과 상태 이름도 같은 규칙을 씁니다. */
  static final String APP_NAME_RULE =
      "must start with \"app.\" and use lowercase letters, digits and _ in each level";

  // 요청마다 이름을 만드는 실수가 메모리와 메시지 크기를 늘리지 않게 합니다.
  static final int MAX_APP_METRICS = 100;
  private static final Pattern APP_NAME = Pattern.compile("app(\\.[a-z][a-z0-9_]*)+");
  private static final Counter NOOP = amount -> {};

  private static final class Entry {
    // gauge면 read, counter면 total과 handle이 있습니다.
    volatile Supplier<? extends Number> read;
    final DoubleAdder total;
    Counter handle;
    // 이 이름의 문제를 경고로 남겼는지입니다. 이름마다 한 번만 남깁니다.
    volatile boolean warned;

    Entry(Supplier<? extends Number> read, DoubleAdder total) {
      this.read = read;
      this.total = total;
    }

    boolean isCounter() {
      return total != null;
    }

    String kind() {
      return isCounter() ? "counter" : "gauge";
    }
  }

  // 등록한 순서대로 보냅니다.
  private final Map<String, Entry> entries = new LinkedHashMap<>();
  private boolean limitWarned;

  static boolean isAppName(String name) {
    return name != null && APP_NAME.matcher(name).matches();
  }

  static String quote(String name) {
    return name == null ? "null" : "\"" + Reports.truncate(name, 100) + "\"";
  }

  synchronized void gauge(String name, Supplier<? extends Number> read) {
    if (read == null) {
      Log.warn("gauge ignored: " + quote(name) + " needs a callback that returns a number");
      return;
    }
    Entry existing = entries.get(name);
    if (existing != null && !existing.isCounter()) {
      existing.read = read;
      existing.warned = false;
      Log.debug(() -> "gauge " + name + " replaced");
      return;
    }
    if (canAdd(name, existing)) {
      entries.put(name, new Entry(read, null));
    }
  }

  synchronized Counter counter(String name) {
    Entry existing = entries.get(name);
    if (existing != null && existing.isCounter()) {
      return existing.handle;
    }
    if (!canAdd(name, existing)) {
      return NOOP;
    }
    Entry entry = new Entry(null, new DoubleAdder());
    entry.handle =
        amount -> {
          if (!Double.isFinite(amount) || amount < 0) {
            warnOnce(
                entry,
                "counter \"" + name + "\" ignored inc(" + amount
                    + "): the amount must be a finite number >= 0");
            return;
          }
          entry.total.add(amount);
        };
    entries.put(name, entry);
    return entry.handle;
  }

  /** 보낼 값을 모읍니다. gauge 콜백에 문제가 있으면 그 값만 뺍니다. */
  List<Messages.Metric> collect() {
    List<Map.Entry<String, Entry>> current;
    synchronized (this) {
      current = new ArrayList<>(entries.entrySet());
    }
    List<Messages.Metric> values = new ArrayList<>(current.size());
    // 콜백은 앱의 코드입니다. 잠금을 쥔 채 부르면 앱의 잠금과 얽힐 수 있습니다.
    for (Map.Entry<String, Entry> item : current) {
      String name = item.getKey();
      Entry entry = item.getValue();
      if (entry.isCounter()) {
        values.add(Messages.Metric.counter(name, Messages.plain(entry.total.sum())));
        continue;
      }
      Number value;
      try {
        value = entry.read.get();
        // JSON에는 NaN과 Infinity가 없으므로 보내지 않습니다.
        if (value == null || !Double.isFinite(value.doubleValue())) {
          warnOnce(
              entry,
              "gauge \"" + name + "\" skipped: callback returned " + value + ", not a finite number");
          continue;
        }
        values.add(Messages.Metric.gauge(name, Messages.plain(value.doubleValue())));
      } catch (Throwable error) {
        warnOnce(
            entry, "gauge \"" + name + "\" skipped: callback threw (" + Log.describe(error) + ")");
      }
    }
    return values;
  }

  private boolean canAdd(String name, Entry existing) {
    if (!isAppName(name)) {
      Log.warn("metric ignored: " + quote(name) + " " + APP_NAME_RULE);
      return false;
    }
    if (existing != null) {
      Log.warn(
          "metric ignored: \"" + name + "\" is already registered as a " + existing.kind());
      return false;
    }
    if (entries.size() >= MAX_APP_METRICS) {
      String message =
          "metric ignored: \"" + name + "\": at most " + MAX_APP_METRICS
              + " app metrics can be registered";
      if (limitWarned) {
        Log.debug(() -> message);
      } else {
        limitWarned = true;
        Log.warn(message);
      }
      return false;
    }
    return true;
  }

  private static void warnOnce(Entry entry, String message) {
    if (entry.warned) {
      Log.debug(() -> message);
      return;
    }
    entry.warned = true;
    Log.warn(message);
  }
}
