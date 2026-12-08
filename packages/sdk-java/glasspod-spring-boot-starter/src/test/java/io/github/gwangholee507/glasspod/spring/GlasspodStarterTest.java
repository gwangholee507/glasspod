package io.github.gwangholee507.glasspod.spring;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.ServerSocket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.json.JsonParserFactory;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Bean;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.handler.TextWebSocketHandler;

/** 실제 서블릿 컨테이너에서 starter를 씁니다. Glasspod 서버 자리는 같은 앱의 /agent가 대신합니다. */
@SpringBootTest(
    classes = GlasspodStarterTest.App.class,
    webEnvironment = SpringBootTest.WebEnvironment.DEFINED_PORT,
    properties = {
      "server.servlet.context-path=/shop",
      "spring.application.name=starter-test",
      "POD_NAME=starter-test-1",
      "POD_NAMESPACE=glasspod-demo"
    })
class GlasspodStarterTest {
  private static final int PORT = freePort();

  @DynamicPropertySource
  static void server(DynamicPropertyRegistry registry) {
    registry.add("server.port", () -> PORT);
    registry.add("GLASSPOD_SERVER", () -> "ws://localhost:" + PORT + "/shop/agent");
  }

  @Autowired FakeServer server;
  @Autowired Gate gate;

  private final HttpClient client = HttpClient.newHttpClient();

  @Test
  void countsRequestsReportsServerErrorsAndAnswersSnapshot() throws Exception {
    Map<String, Object> hello = server.await("hello", message -> true);
    assertThat(hello.get("sdk")).isEqualTo(Map.of("lang", "java", "version", "0.0.0"));
    assertThat(hello.get("app")).isEqualTo(Map.of("name", "starter-test"));
    server.await("metrics", message -> value(message, "http.requests.total") != null);

    assertThat(get("/orders/1234")).isEqualTo(200);
    assertThat(get("/boom/1234")).isEqualTo(500);
    assertThat(get("/async-boom")).isEqualTo(500);
    assertThat(get("/error-500")).isEqualTo(500);
    assertThat(get("/missing")).isEqualTo(404);
    assertThat(get("/handled")).isEqualTo(200);
    assertThat(get("/handled-conflict")).isEqualTo(409);
    assertThat(get("/actuator/ping")).isEqualTo(200);

    Map<String, Object> metrics =
        server.await("metrics", message -> number(value(message, "http.requests.total")) >= 7);
    // 제외한 경로는 세지 않습니다.
    assertThat(number(value(metrics, "http.requests.total"))).isEqualTo(7);
    assertThat(number(value(metrics, "http.requests.errors_total"))).isEqualTo(3);

    server.await("event", message -> "GET /shop/error-500".equals(route(message)));
    assertThat(server.of("event"))
        .extracting(message -> route(message) + " " + data(message).get("errorType"))
        .containsExactlyInAnyOrder(
            "GET /shop/boom/{id} IllegalStateException",
            "GET /shop/async-boom UnsupportedOperationException",
            "GET /shop/error-500 StackOverflowError");

    CompletableFuture<Integer> slow = CompletableFuture.supplyAsync(() -> get("/slow"));
    assertThat(gate.entered.await(10, TimeUnit.SECONDS)).isTrue();
    server.send("{\"type\":\"request\",\"id\":\"s1\",\"action\":\"snapshot\"}");
    Map<String, Object> response = server.await("response", message -> true);
    gate.release.countDown();

    assertThat(response.get("ok")).isEqualTo(true);
    assertThat((List<?>) data(response).get("inFlight"))
        .singleElement()
        .extracting(item -> ((Map<?, ?>) item).get("route"))
        .isEqualTo("GET /shop/slow");
    assertThat(slow.get(10, TimeUnit.SECONDS)).isEqualTo(200);
  }

  private int get(String path) {
    HttpRequest request =
        HttpRequest.newBuilder(URI.create("http://localhost:" + PORT + "/shop" + path)).build();
    try {
      return client.send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
    } catch (IOException error) {
      throw new UncheckedIOException(error);
    } catch (InterruptedException error) {
      throw new IllegalStateException(error);
    }
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> data(Map<String, Object> message) {
    return (Map<String, Object>) message.get("data");
  }

  private static Object route(Map<String, Object> message) {
    return data(message).get("route");
  }

  private static Object value(Map<String, Object> metrics, String name) {
    for (Object item : (List<?>) metrics.get("values")) {
      if (name.equals(((Map<?, ?>) item).get("name"))) {
        return ((Map<?, ?>) item).get("value");
      }
    }
    return null;
  }

  private static long number(Object value) {
    return value == null ? -1 : ((Number) value).longValue();
  }

  private static int freePort() {
    try (ServerSocket socket = new ServerSocket(0)) {
      return socket.getLocalPort();
    } catch (IOException error) {
      throw new UncheckedIOException(error);
    }
  }

  static class Gate {
    final CountDownLatch entered = new CountDownLatch(1);
    final CountDownLatch release = new CountDownLatch(1);
  }

  static class FakeServer extends TextWebSocketHandler {
    private final List<Map<String, Object>> received = new CopyOnWriteArrayList<>();
    private volatile WebSocketSession session;

    @Override
    protected void handleTextMessage(WebSocketSession current, TextMessage message)
        throws IOException {
      Map<String, Object> parsed = JsonParserFactory.getJsonParser().parseMap(message.getPayload());
      received.add(parsed);
      if ("hello".equals(parsed.get("type"))) {
        session = current;
        send("{\"type\":\"welcome\",\"metricsIntervalMs\":1000,\"maxEventsPerMinute\":120}");
      }
    }

    @Override
    public void afterConnectionClosed(WebSocketSession current, CloseStatus status) {
      session = null;
    }

    synchronized void send(String text) throws IOException {
      session.sendMessage(new TextMessage(text));
    }

    List<Map<String, Object>> of(String type) {
      return received.stream().filter(message -> type.equals(message.get("type"))).toList();
    }

    Map<String, Object> await(String type, java.util.function.Predicate<Map<String, Object>> match)
        throws InterruptedException {
      return until(() -> of(type).stream().filter(match).findFirst().orElse(null), type);
    }

    private static <T> T until(Supplier<T> read, String what) throws InterruptedException {
      long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
      T value = read.get();
      while (value == null) {
        assertThat(System.nanoTime()).as("waiting for " + what).isLessThan(deadline);
        Thread.sleep(20);
        value = read.get();
      }
      return value;
    }
  }

  @SpringBootApplication
  @EnableWebSocket
  static class App {
    @Bean
    FakeServer fakeServer() {
      return new FakeServer();
    }

    @Bean
    Gate gate() {
      return new Gate();
    }

    @Bean
    WebSocketConfigurer agent(FakeServer server) {
      return registry -> registry.addHandler(server, "/agent");
    }

    @Bean
    Controller controller(Gate gate) {
      return new Controller(gate);
    }
  }

  @RestController
  static class Controller {
    private final Gate gate;

    Controller(Gate gate) {
      this.gate = gate;
    }

    @GetMapping("/orders/{id}")
    String order(@PathVariable String id) {
      return id;
    }

    @GetMapping("/boom/{id}")
    String boom(@PathVariable String id) {
      throw new IllegalStateException("boom");
    }

    @GetMapping("/async-boom")
    CompletableFuture<String> asyncBoom() {
      return CompletableFuture.supplyAsync(
          () -> {
            throw new UnsupportedOperationException("later");
          });
    }

    @GetMapping("/error-500")
    String error() {
      throw new StackOverflowError("deep");
    }

    @GetMapping("/missing")
    String missing() {
      throw new ResponseStatusException(HttpStatus.NOT_FOUND);
    }

    @GetMapping("/handled")
    String handled() {
      throw new NumberFormatException("handled");
    }

    @ExceptionHandler(NumberFormatException.class)
    String recover() {
      return "recovered";
    }

    @GetMapping("/handled-conflict")
    String handledConflict() {
      throw new ArithmeticException("conflict");
    }

    @ExceptionHandler(ArithmeticException.class)
    ResponseEntity<String> conflict() {
      return ResponseEntity.status(HttpStatus.CONFLICT).body("conflict");
    }

    @GetMapping("/actuator/ping")
    String ping() {
      return "ok";
    }

    @GetMapping("/slow")
    String slow() throws InterruptedException {
      gate.entered.countDown();
      gate.release.await(20, TimeUnit.SECONDS);
      return "done";
    }
  }
}
