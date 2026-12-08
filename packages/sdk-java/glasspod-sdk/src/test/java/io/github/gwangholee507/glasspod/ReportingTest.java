package io.github.gwangholee507.glasspod;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class ReportingTest {
  @Test
  void keepsTheCauseWithinTheStackLimit() {
    Exception cause = new IllegalArgumentException("root cause");
    Exception error = new RuntimeException("wrapper", cause);
    StackTraceElement[] deep = new StackTraceElement[200];
    for (int i = 0; i < deep.length; i++) {
      deep[i] = new StackTraceElement("demo.Filter", "doFilter", "Filter.java", i);
    }
    error.setStackTrace(deep);
    cause.setStackTrace(deep);

    String stack = Reports.stack(error);

    assertThat(stack).contains("Caused by: java.lang.IllegalArgumentException: root cause");
    assertThat(stack.split("\n")).hasSizeLessThanOrEqualTo(Reports.MAX_STACK_LINES);
    assertThat(stack.length()).isLessThanOrEqualTo(Reports.MAX_STACK_CHARS + 3);
  }

  @Test
  void sendsWithoutDataThatCannotBeSent() {
    Map<String, Object> circular = new HashMap<>();
    circular.put("self", circular);
    for (Map<String, ?> data :
        List.of(circular, Map.of("at", new Object()), Map.of("big", "x".repeat(9000)))) {
      EventContent content =
          Reports.custom("app.a", EventLevel.WARN, "m".repeat(2000), data, new Log.Once());
      assertThat(content.dataJson()).isNull();
      assertThat(content.message()).hasSize(Reports.MAX_MESSAGE_CHARS + 3);
    }
    assertThat(Reports.custom("orders.a", null, null, null, new Log.Once())).isNull();
  }

  @Test
  void sendsOnlyFiniteGaugesAndKeepsCounters() {
    Registry registry = new Registry();
    registry.gauge("app.queue.length", () -> 3);
    registry.gauge("app.broken", () -> Double.NaN);
    registry.gauge(
        "app.throws",
        () -> {
          throw new IllegalStateException("no");
        });
    registry.gauge("queue.length", () -> 1);
    Counter counter = registry.counter("app.orders.created");
    counter.inc();
    counter.inc(2);
    counter.inc(-1);
    registry.counter("app.queue.length").inc();

    assertThat(registry.collect())
        .containsExactly(
            Messages.Metric.gauge("app.queue.length", 3L),
            Messages.Metric.counter("app.orders.created", 3L));
  }

  @Test
  void countsRequestsOnlyWhenAnIntegrationUsesIt() {
    HttpRequests http = new HttpRequests();
    assertThat(http.collect()).isEmpty();

    http.use();
    HttpRequests.Tracked failed = http.begin("GET");
    failed.finish(true);
    failed.finish(true);
    http.begin("GET").finish(false);
    http.begin("POST").route("/orders");

    assertThat(http.collect())
        .extracting(Messages.Metric::name)
        .containsExactly(
            "http.requests.total",
            "http.requests.errors_total",
            "http.requests.duration_p50_ms",
            "http.requests.duration_p99_ms",
            "http.requests.duration_max_ms",
            "http.requests.in_flight");
    assertThat(http.inFlight()).singleElement().extracting(m -> m.get("route")).isEqualTo("POST /orders");
    // 지난 전송 뒤에 끝난 요청이 없으면 응답 시간은 보내지 않습니다.
    assertThat(http.collect())
        .containsExactly(
            Messages.Metric.counter("http.requests.total", 2L),
            Messages.Metric.counter("http.requests.errors_total", 1L),
            Messages.Metric.gauge("http.requests.in_flight", 1));
  }

  @Test
  void reportsBeforeTheAppsOwnCrashHandler() {
    Thread.UncaughtExceptionHandler original = Thread.getDefaultUncaughtExceptionHandler();
    StringBuilder calls = new StringBuilder();
    try {
      Thread.setDefaultUncaughtExceptionHandler((thread, error) -> calls.append("app "));
      Thread.UncaughtExceptionHandler apps = Thread.getDefaultUncaughtExceptionHandler();
      CrashHandler handler =
          CrashHandler.install(
              (thread, error) -> {
                calls.append("sdk ");
                throw new IllegalStateException("sdk failed");
              });

      handler.uncaughtException(Thread.currentThread(), new RuntimeException("boom"));
      handler.uninstall();

      assertThat(calls).hasToString("sdk app ");
      assertThat(Thread.getDefaultUncaughtExceptionHandler()).isSameAs(apps);
    } finally {
      Thread.setDefaultUncaughtExceptionHandler(original);
    }
  }
}
