package io.github.gwangholee507.glasspod.demo;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * 고장 스위치를 켜고 끄는 관리 포트입니다. Tomcat과 따로 JDK의 HttpServer를 써서, 요청 스레드가 모두 막혀도
 * 스위치를 끌 수 있고 이 요청은 http.* 지표에 들어가지 않습니다. 기본은 127.0.0.1에만 엽니다.
 */
@Component
class AdminServer {
  private static final Logger log = LoggerFactory.getLogger(AdminServer.class);

  private final Faults faults;
  private final JsonMapper json;
  private final HttpServer server;

  AdminServer(
      Faults faults,
      JsonMapper json,
      @Value("${demo.admin.host}") String host,
      @Value("${demo.admin.port}") int port)
      throws IOException {
    this.faults = faults;
    this.json = json;
    this.server = HttpServer.create(new InetSocketAddress(host, port), 0);
    server.createContext("/", this::handle);
    server.start();
    log.info("admin listening address={}:{}", host, port);
  }

  @PreDestroy
  void stop() {
    server.stop(0);
  }

  private void handle(HttpExchange exchange) throws IOException {
    try (exchange) {
      try {
        route(exchange);
      } catch (FaultParams.InvalidValueException invalid) {
        send(exchange, 400, Map.of("error", "invalid-parameter", "detail", invalid.getMessage()));
      }
    }
  }

  private void route(HttpExchange exchange) throws IOException {
    String method = exchange.getRequestMethod();
    String path = exchange.getRequestURI().getPath();
    boolean post = method.equals("POST");
    boolean delete = method.equals("DELETE");
    if (path.equals("/faults")) {
      if (delete) {
        faults.clearAll();
      } else if (!method.equals("GET")) {
        notAllowed(exchange);
        return;
      }
      send(exchange, 200, faults.state());
      return;
    }
    switch (path) {
      case "/faults/slow", "/faults/hang", "/faults/errors", "/faults/leak" -> {
        if (post) {
          turnOn(path, FaultParams.parse(exchange.getRequestURI().getRawQuery()));
        } else if (delete) {
          turnOff(path);
        } else {
          notAllowed(exchange);
          return;
        }
        send(exchange, 200, faults.state());
      }
      case "/faults/crash" -> {
        if (!post) {
          notAllowed(exchange);
          return;
        }
        Faults.CrashKind kind =
            FaultParams.parse(exchange.getRequestURI().getRawQuery()).crashKind();
        // 일으키면 답할 수 없으므로 답을 다 보낸 뒤에 일으킵니다.
        send(
            exchange,
            202,
            Map.of("accepted", "crash", "kind", kind == Faults.CrashKind.EXIT ? "exit" : "halt"));
        faults.crash(kind);
      }
      default -> send(exchange, 404, Map.of("error", "not-found", "detail", path));
    }
  }

  private void turnOn(String path, FaultParams params) {
    switch (path) {
      case "/faults/slow" -> faults.slow(params.integer("delayMs", 1500, 1, 60_000));
      case "/faults/hang" -> faults.hang();
      case "/faults/errors" ->
          faults.errors(
              params.integer("perSecond", 50, 1, 1000), params.integer("distinct", 1, 1, 100));
      default -> faults.leak(params.integer("mbPerSec", 10, 1, 1000));
    }
  }

  private void turnOff(String path) {
    switch (path) {
      case "/faults/slow" -> faults.clearSlow();
      case "/faults/hang" -> faults.clearHang();
      case "/faults/errors" -> faults.clearErrors();
      default -> faults.clearLeak();
    }
  }

  private void notAllowed(HttpExchange exchange) throws IOException {
    send(exchange, 405, Map.of("error", "method-not-allowed", "detail", exchange.getRequestMethod()));
  }

  private void send(HttpExchange exchange, int status, Map<String, ?> body) throws IOException {
    byte[] bytes = json.writeValueAsBytes(body);
    exchange.getResponseHeaders().set("Content-Type", "application/json");
    exchange.sendResponseHeaders(status, bytes.length);
    try (OutputStream out = exchange.getResponseBody()) {
      out.write(bytes);
    }
  }
}
