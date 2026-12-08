package io.github.gwangholee507.glasspod;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.LongAdder;
import java.util.function.LongSupplier;

/**
 * HTTP 요청을 세는 곳입니다. 서버 통합(glasspod-spring-boot-starter의 필터)이 씁니다.
 * 앱 코드에서 직접 부를 일은 없습니다. {@link Glasspod#httpRequests()}로 얻습니다.
 */
public final class HttpRequests {
  static final int MAX_ROUTE_CHARS = 200;
  static final int MAX_IN_FLIGHT = 100;

  /** 처리 중인 요청 하나입니다. */
  public final class Tracked {
    private final String method;
    private final long startedAt = nanos.getAsLong();
    private final AtomicBoolean finished = new AtomicBoolean();
    private volatile String route;

    private Tracked(String method) {
      this.method = method == null || method.isEmpty() ? "?" : Reports.truncate(method, 20);
    }

    /** 라우트 모양(예: /orders/{id})을 적습니다. 실제 경로는 넣지 않습니다. */
    public void route(String pattern) {
      if (pattern != null && !pattern.isEmpty()) {
        route = Reports.truncate(method + " " + pattern, MAX_ROUTE_CHARS);
      }
    }

    /** "GET /orders/{id}" 모양입니다. 정해지기 전이면 null입니다. */
    public String route() {
      return route;
    }

    /** 요청이 끝났을 때 부릅니다. failed는 5xx 응답이거나 예외가 밖으로 나간 경우입니다. 두 번째부터는 무시합니다. */
    public void finish(boolean failed) {
      if (!finished.compareAndSet(false, true)) {
        return;
      }
      active.remove(this);
      total.increment();
      if (failed) {
        errors.increment();
      }
      durations.record((nanos.getAsLong() - startedAt) / 1000);
    }
  }

  private final LongSupplier nanos;
  private final LongAdder total = new LongAdder();
  private final LongAdder errors = new LongAdder();
  private final Histogram durations = new Histogram();
  private final Set<Tracked> active = ConcurrentHashMap.newKeySet();
  // 통합이 한 번이라도 가져갔는지입니다. 아니면 http.* 값을 보내지 않습니다.
  private volatile boolean used;

  HttpRequests() {
    this(System::nanoTime);
  }

  HttpRequests(LongSupplier nanos) {
    this.nanos = nanos;
  }

  void use() {
    used = true;
  }

  public Tracked begin(String method) {
    Tracked request = new Tracked(method);
    active.add(request);
    return request;
  }

  /** 보낼 http.* 값을 모으고 응답 시간 기록을 비웁니다. */
  List<Messages.Metric> collect() {
    List<Messages.Metric> values = new ArrayList<>();
    if (!used) {
      return values;
    }
    values.add(Messages.Metric.counter("http.requests.total", total.sum()));
    values.add(Messages.Metric.counter("http.requests.errors_total", errors.sum()));
    // 지난 collect() 뒤에 끝난 요청이 없으면 응답 시간은 보내지 않습니다.
    Histogram.Summary summary = durations.drain();
    if (summary != null) {
      values.add(gaugeMs("http.requests.duration_p50_ms", summary.p50()));
      values.add(gaugeMs("http.requests.duration_p99_ms", summary.p99()));
      values.add(gaugeMs("http.requests.duration_max_ms", summary.max()));
    }
    values.add(Messages.Metric.gauge("http.requests.in_flight", active.size()));
    return values;
  }

  /** snapshot의 inFlight입니다. 시작한 순서(경과 시간이 긴 것부터)로 MAX_IN_FLIGHT개까지입니다. */
  List<Map<String, Object>> inFlight() {
    long now = nanos.getAsLong();
    return active.stream()
        .sorted(Comparator.comparingLong((Tracked request) -> request.startedAt - now))
        .limit(MAX_IN_FLIGHT)
        .map(
            request -> {
              String route = request.route;
              return Messages.ordered(
                  "route",
                  route != null ? route : request.method,
                  "elapsedMs",
                  Math.max(0, (now - request.startedAt) / 1_000_000));
            })
        .toList();
  }

  private static Messages.Metric gaugeMs(String name, long micros) {
    return Messages.Metric.gauge(name, Messages.plain(micros / 1000.0));
  }
}
