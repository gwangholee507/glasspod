package io.github.gwangholee507.glasspod;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;

/**
 * packages/sdk-java/contract/의 파일을 TypeScript 쪽(packages/protocol/src/contract.test.ts)도 JSON Schema로
 * 검증합니다. 여기서는 SDK가 만드는 메시지가 sdk-*.json과 같은지, server-*.json을 읽는지 봅니다.
 */
class ContractTest {
  private static final Path CONTRACT = Path.of("..", "contract");
  private static final String INSTANCE = "3f0c2a8e-6d1b-4a5e-9a0f-1c2d3e4f5a6b";

  private static String read(String name) {
    try {
      return Files.readString(CONTRACT.resolve(name));
    } catch (IOException error) {
      throw new AssertionError(error);
    }
  }

  private static void assertSame(String message, String file) {
    assertThat(Json.parse(message)).as(file).isEqualTo(Json.parse(read(file)));
  }

  @Test
  void hello() {
    assertSame(
        Messages.hello(
            0,
            1795000000000L,
            Glasspod.SDK_VERSION,
            "glasspod-demo",
            "spring-sample-1",
            INSTANCE,
            new AppInfo("spring-sample", "1.2.3"),
            Snapshot.SUPPORTED_ACTIONS,
            "header.payload.signature"),
        "sdk-hello.json");
    assertSame(
        Messages.hello(
            0,
            1795000000000L,
            Glasspod.SDK_VERSION,
            "glasspod-demo",
            "spring-sample-1",
            INSTANCE,
            null,
            Snapshot.SUPPORTED_ACTIONS,
            null),
        "sdk-hello-minimal.json");
    assertThat(((Map<?, ?>) Json.parse(read("sdk-hello.json"))).get("protocol"))
        .isEqualTo((long) Messages.PROTOCOL_VERSION);
  }

  @Test
  void metrics() {
    assertSame(
        Messages.metrics(
            1,
            1795000005000L,
            List.of(
                Messages.Metric.gauge("runtime.heap.used_bytes", 52428800L),
                Messages.Metric.counter("runtime.cpu.total_ms", 1200L),
                Messages.Metric.gauge("http.requests.duration_p99_ms", Messages.plain(12.5)),
                Messages.Metric.gauge("app.queue.length", Messages.plain(3.0)))),
        "sdk-metrics.json");
  }

  @Test
  void events() {
    IllegalStateException error = new IllegalStateException("no \"stock\"\nfor order");
    error.setStackTrace(
        new StackTraceElement[] {new StackTraceElement("demo.Orders", "find", "Orders.java", 42)});
    EventContent exception =
        Reports.exception(error, Map.of("route", "GET /orders/{id}"), null, new Log.Once());
    assertSame(Messages.event(2, 1795000006000L, exception, 3), "sdk-event-exception.json");

    StateStore states = new StateStore(new Log.Once());
    states.set("app.mode", "ready");
    EventContent state = states.set("app.mode", "draining");
    assertSame(Messages.event(3, 1795000007000L, state, 1), "sdk-event-state.json");
  }

  @Test
  void responses() {
    AtomicLong nanos = new AtomicLong();
    HttpRequests http = new HttpRequests(nanos::get);
    http.begin("GET").route("/orders/{id}");
    nanos.set(8_200_000_000L);
    http.begin("POST");
    StateStore states = new StateStore(new Log.Once());
    states.set("app.mode", "draining");
    Messages.Answer ok =
        Snapshot.answer(
            "snapshot",
            () -> Snapshot.data(states.current(), http.inFlight(), 12.345, 52428800L));
    assertSame(Messages.response(4, 1795000008000L, "r-1", ok), "sdk-response-snapshot.json");

    Messages.Answer unknown = Snapshot.answer("threadDump", () -> Map.of());
    assertSame(Messages.response(5, 1795000009000L, "r-2", unknown), "sdk-response-error.json");
  }

  @Test
  void serverMessages() {
    assertThat(ServerMessage.parse(read("server-welcome.json")))
        .isEqualTo(new ServerMessage.Welcome(5000, 120, 15000L));
    assertThat(ServerMessage.parse(read("server-reject.json")))
        .isEqualTo(new ServerMessage.Reject("token-missing"));
    assertThat(ServerMessage.parse(read("server-request.json")))
        .isEqualTo(new ServerMessage.Request("r-1", "snapshot"));
    assertThat(ServerMessage.parse(read("server-heartbeat.json")))
        .isEqualTo(new ServerMessage.Heartbeat());
  }
}
