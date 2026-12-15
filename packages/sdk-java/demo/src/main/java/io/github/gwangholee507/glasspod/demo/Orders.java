package io.github.gwangholee507.glasspod.demo;

import io.github.gwangholee507.glasspod.Counter;
import io.github.gwangholee507.glasspod.Glasspod;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 주문 API와 큐, 작업자입니다. 접수한 주문은 큐에 넣고 작업자 2개가 꺼내 가짜 DB에 씁니다.
 * 가짜 DB가 느려지면 처리량이 줄어 큐가 쌓입니다(design.md 6장).
 */
@RestController
class Orders {
  // 느려짐이 길어져도 메모리가 계속 늘지 않게 합니다.
  static final int QUEUE_LIMIT = 10_000;
  private static final int WORKERS = 2;

  private final FakeDb db;
  private final BlockingQueue<Long> queue = new LinkedBlockingQueue<>(QUEUE_LIMIT);
  private final AtomicLong nextId = new AtomicLong();
  private final Counter created = Glasspod.counter("app.orders.created");
  private final Counter processed = Glasspod.counter("app.orders.processed");
  private final Counter failed = Glasspod.counter("app.orders.failed");

  Orders(FakeDb db, @Value("${demo.app-gauges}") boolean appGauges) {
    this.db = db;
    if (appGauges) {
      Glasspod.gauge("app.queue.length", queue::size);
    }
    for (int i = 1; i <= WORKERS; i++) {
      Thread worker = new Thread(this::work, "order-worker-" + i);
      worker.setDaemon(true);
      worker.start();
    }
  }

  @GetMapping("/orders/{id}")
  Map<String, Object> order(@PathVariable long id) {
    db.query();
    return Map.of("id", id, "status", "shipped");
  }

  @PostMapping("/orders")
  ResponseEntity<Map<String, Object>> create() {
    long id = nextId.incrementAndGet();
    if (!queue.offer(id)) {
      return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
          .body(Map.of("error", "queue-full"));
    }
    created.inc();
    return ResponseEntity.accepted().body(Map.of("id", id, "queued", queue.size()));
  }

  // 예외마다 stack을 출력하지 않게 여기서 답합니다. 최종 상태가 500이라 SDK는 route와 함께 보냅니다.
  @ExceptionHandler(FakeDb.DbTimeoutException.class)
  ResponseEntity<Map<String, Object>> timeout(FakeDb.DbTimeoutException error) {
    return ResponseEntity.internalServerError().body(Map.of("error", error.getMessage()));
  }

  // 실패한 주문은 다시 넣지 않고 세기만 합니다. 작업 틀(executor)처럼 Error도 잡고 계속 돕니다.
  private void work() {
    while (true) {
      try {
        queue.take();
        db.query();
        processed.inc();
      } catch (InterruptedException interrupted) {
        return;
      } catch (Throwable error) {
        failed.inc();
        Glasspod.exception(error, Map.of("job", "process-order"));
      }
    }
  }
}
