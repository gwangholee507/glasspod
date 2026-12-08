package io.github.gwangholee507.glasspod.sample;

import io.github.gwangholee507.glasspod.Counter;
import io.github.gwangholee507.glasspod.Glasspod;
import java.util.Map;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.ContextClosedEvent;
import org.springframework.context.event.EventListener;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * Java SDK를 확인하는 작은 앱입니다(docs/guides/T31.md). Glasspod 코드는 지표와 상태를 알리는 몇 줄뿐이고,
 * 연결, runtime 지표, HTTP 요청, 컨트롤러 예외는 starter가 합니다.
 */
@SpringBootApplication
@EnableScheduling
public class SampleApplication {
  public static void main(String[] args) {
    SpringApplication.run(SampleApplication.class, args);
  }

  @RestController
  static class Orders {
    private final Queue<Long> queue = new ConcurrentLinkedQueue<>();
    private final Counter created = Glasspod.counter("app.orders.created");

    Orders() {
      Glasspod.gauge("app.queue.length", queue::size);
    }

    @GetMapping("/orders/{id}")
    Map<String, Object> order(@PathVariable long id) {
      return Map.of("id", id, "status", "done");
    }

    @PostMapping("/orders")
    Map<String, Object> create() {
      long id = System.nanoTime();
      queue.add(id);
      created.inc();
      return Map.of("id", id);
    }

    @Scheduled(fixedDelay = 100)
    void work() {
      queue.poll();
    }

    /** 처리하지 않는 예외: 500, errors_total, exception event */
    @GetMapping("/boom")
    String boom() {
      throw new IllegalStateException("no stock", new IllegalArgumentException("bad quantity"));
    }

    /** 4xx로 바꾼 예외: event 없음 */
    @GetMapping("/missing")
    String missing() {
      throw new ResponseStatusException(HttpStatus.NOT_FOUND, "no such order");
    }

    /** @ExceptionHandler가 200으로 바꾼 예외: event 없음 */
    @GetMapping("/handled")
    String handled() {
      throw new UnsupportedOperationException("handled");
    }

    @ExceptionHandler(UnsupportedOperationException.class)
    String recover() {
      return "recovered";
    }

    /** snapshot의 inFlight에서 볼 느린 요청입니다. */
    @GetMapping("/slow")
    String slow(@RequestParam(defaultValue = "5000") long ms) throws InterruptedException {
      Thread.sleep(Math.min(Math.max(ms, 0), 60_000));
      return "done";
    }

    /** 처리되지 않은 예외로 스레드 하나가 끝납니다. 프로세스는 계속 돕니다. */
    @PostMapping("/crash-thread")
    String crashThread() {
      new Thread(
              () -> {
                throw new IllegalStateException("worker died");
              },
              "payment-worker")
          .start();
      return "started";
    }

    /** 앱이 잡은 예외를 직접 알립니다. */
    @PostMapping("/report")
    String report() {
      Glasspod.exception(new IllegalStateException("sync failed"), Map.of("job", "payment-sync"));
      return "reported";
    }

    @EventListener(ApplicationReadyEvent.class)
    void ready() {
      Glasspod.state("app.mode", "ready");
    }

    @EventListener(ContextClosedEvent.class)
    void draining() {
      Glasspod.state("app.mode", "draining");
    }
  }
}
