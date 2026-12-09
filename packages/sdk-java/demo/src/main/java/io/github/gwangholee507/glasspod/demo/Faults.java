package io.github.gwangholee507.glasspod.demo;

import io.github.gwangholee507.glasspod.Glasspod;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * 고장 스위치입니다. 이어지는 고장(느려짐, 요청 스레드 고갈, 예외 폭주, 메모리 증가)은 켜고 끄고,
 * 크래시는 부르면 일으킵니다. 고장은 SDK로 알리지 않고 로그에만 남깁니다. Glasspod가 실제 신호로 판단하는지 보려는 것입니다.
 */
@Component
class Faults {
  private static final Logger log = LoggerFactory.getLogger(Faults.class);
  private static final long TICK_MS = 100;
  // G1의 큰 객체가 되지 않는 크기입니다(region 1MB의 절반보다 작음).
  private static final int CHUNK_BYTES = 256 * 1024;
  private static final int CHUNKS_PER_MB = 4;

  enum CrashKind {
    EXIT,
    HALT
  }

  static class PaymentException extends RuntimeException {
    PaymentException(String message) {
      super(message);
    }
  }

  static class DemoCrashException extends RuntimeException {
    DemoCrashException(String message) {
      super(message);
    }
  }

  private record Errors(int perSecond, int distinct) {}

  /** 메모리 증가 하나입니다. 끄면 통째로 버려 붙잡은 배열을 놓습니다. */
  private static final class Leak {
    private final List<byte[]> retained = new ArrayList<>();
    private volatile int mbPerSec;
    private volatile int chunks;
    private volatile boolean stopped;
    private Thread thread;
  }

  private final FakeDb db;
  private final ScheduledExecutorService timer;
  private Integer slowDelayMs;
  private boolean hang;
  private Errors errors;
  private ScheduledFuture<?> errorTask;
  private Leak leak;

  Faults(FakeDb db) {
    this.db = db;
    this.timer =
        new ScheduledThreadPoolExecutor(
            1,
            task -> {
              Thread thread = new Thread(task, "demo-faults");
              thread.setDaemon(true);
              return thread;
            });
  }

  /** 지금 켜진 고장입니다. 꺼져 있으면 null(hang은 false)입니다. */
  synchronized Map<String, Object> state() {
    Map<String, Object> state = new LinkedHashMap<>();
    state.put("slow", slowDelayMs == null ? null : Map.of("delayMs", slowDelayMs));
    state.put("hang", hang);
    state.put(
        "errors",
        errors == null
            ? null
            : Map.of("perSecond", errors.perSecond(), "distinct", errors.distinct()));
    state.put(
        "leak",
        leak == null
            ? null
            : Map.of("mbPerSec", leak.mbPerSec, "retainedMb", leak.chunks / CHUNKS_PER_MB));
    return state;
  }

  synchronized void slow(int delayMs) {
    slowDelayMs = delayMs;
    db.slow(delayMs);
    log.info("fault on name=slow delayMs={}", delayMs);
  }

  synchronized void clearSlow() {
    if (slowDelayMs != null) {
      slowDelayMs = null;
      db.slow(0);
      log.info("fault off name=slow");
    }
  }

  synchronized void hang() {
    hang = true;
    db.hang();
    log.info("fault on name=hang");
  }

  synchronized void clearHang() {
    if (hang) {
      hang = false;
      db.release();
      log.info("fault off name=hang");
    }
  }

  /** 다시 켜면 값을 바꿉니다. distinct가 1이면 메시지가 모두 같아 SDK가 묶습니다. */
  synchronized void errors(int perSecond, int distinct) {
    stopErrorTask();
    errors = new Errors(perSecond, distinct);
    // 100ms마다 나눠 부릅니다. 나머지는 다음 번에 넘깁니다.
    long[] counted = {0, 0};
    errorTask =
        timer.scheduleAtFixedRate(
            () -> {
              counted[0] += perSecond;
              while (counted[0] >= 1000 / TICK_MS) {
                counted[0] -= 1000 / TICK_MS;
                report(counted[1]++, distinct);
              }
            },
            TICK_MS,
            TICK_MS,
            TimeUnit.MILLISECONDS);
    log.info("fault on name=errors perSecond={} distinct={}", perSecond, distinct);
  }

  synchronized void clearErrors() {
    if (errors != null) {
      stopErrorTask();
      errors = null;
      log.info("fault off name=errors");
    }
  }

  private void stopErrorTask() {
    if (errorTask != null) {
      errorTask.cancel(false);
      errorTask = null;
    }
  }

  private static void report(long raised, int distinct) {
    String message =
        distinct == 1
            ? "payment gateway unavailable"
            : "payment gateway unavailable (code " + (raised % distinct + 1) + ")";
    Glasspod.exception(new PaymentException(message), Map.of("job", "payment-sync"));
  }

  /** 다시 켜면 속도만 바꾸고 붙잡은 메모리는 그대로 둡니다. */
  synchronized void leak(int mbPerSec) {
    if (leak == null) {
      Leak created = new Leak();
      created.mbPerSec = mbPerSec;
      created.thread = new Thread(() -> grow(created), "demo-leak");
      created.thread.setDaemon(true);
      created.thread.start();
      leak = created;
    } else {
      leak.mbPerSec = mbPerSec;
    }
    log.info("fault on name=leak mbPerSec={}", mbPerSec);
  }

  synchronized void clearLeak() {
    if (leak != null) {
      int retainedMb = leak.chunks / CHUNKS_PER_MB;
      leak.stopped = true;
      leak.thread.interrupt();
      leak = null;
      log.info("fault off name=leak retainedMb={}", retainedMb);
    }
  }

  // OutOfMemoryError는 잡지 않습니다. 이 스레드가 끝나고, 붙잡은 메모리는 스위치를 끌 때까지 남습니다.
  private static void grow(Leak leak) {
    long owed = 0;
    while (!leak.stopped) {
      owed += (long) leak.mbPerSec * CHUNKS_PER_MB;
      while (owed >= 1000 / TICK_MS && !leak.stopped) {
        owed -= 1000 / TICK_MS;
        byte[] chunk = new byte[CHUNK_BYTES];
        // 값을 써서 실제 메모리를 쓰게 합니다.
        Arrays.fill(chunk, (byte) 1);
        leak.retained.add(chunk);
        leak.chunks = leak.retained.size();
      }
      try {
        Thread.sleep(TICK_MS);
      } catch (InterruptedException stop) {
        return;
      }
    }
  }

  synchronized void clearAll() {
    clearSlow();
    clearHang();
    clearErrors();
    clearLeak();
  }

  /**
   * 100ms 뒤에 일으킵니다. EXIT는 처리되지 않은 예외를 던져 앱의 기본 처리기가 System.exit(1)을 부르게 하고,
   * HALT는 종료 훅 없이 바로 끝냅니다. 둘 다 종료 코드 1입니다.
   */
  void crash(CrashKind kind) {
    log.info("fault on name=crash kind={}", kind == CrashKind.EXIT ? "exit" : "halt");
    new Thread(
            () -> {
              try {
                Thread.sleep(TICK_MS);
              } catch (InterruptedException ignored) {
                return;
              }
              if (kind == CrashKind.HALT) {
                Runtime.getRuntime().halt(1);
              }
              throw new DemoCrashException("demo crash: uncaught exception");
            },
            "demo-crash")
        .start();
  }
}
