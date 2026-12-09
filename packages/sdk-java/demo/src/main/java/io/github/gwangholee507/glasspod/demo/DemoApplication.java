package io.github.gwangholee507.glasspod.demo;

import io.github.gwangholee507.glasspod.Glasspod;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.ContextClosedEvent;
import org.springframework.context.event.EventListener;

/**
 * Glasspod의 Java 데모 앱입니다(docs/guides/T39.md). 주문 앱처럼 동작하면서 SDK로 상태를 보내고,
 * 관리 포트의 고장 스위치로 일부러 문제를 일으킵니다. 고장은 SDK로 알리지 않고 로그에만 남깁니다.
 */
@SpringBootApplication
public class DemoApplication {
  private final Faults faults;

  DemoApplication(Faults faults) {
    this.faults = faults;
  }

  public static void main(String[] args) {
    // SDK가 시작되기 전에 두어야 SDK가 이 처리기를 감싸, 먼저 보고한 뒤 부릅니다.
    Thread.setDefaultUncaughtExceptionHandler(DemoApplication::uncaught);
    SpringApplication.run(DemoApplication.class, args);
  }

  // 크래시 스위치의 예외만 프로세스를 끝냅니다. 그 밖의 예외는 JVM 기본처럼 출력하고 그 스레드만 끝납니다.
  private static void uncaught(Thread thread, Throwable error) {
    System.err.print("Exception in thread \"" + thread.getName() + "\" ");
    error.printStackTrace(System.err);
    if (error instanceof Faults.DemoCrashException) {
      System.exit(1);
    }
  }

  @EventListener(ApplicationReadyEvent.class)
  void ready() {
    Glasspod.state("app.mode", "ready");
  }

  // 웹 서버가 남은 요청을 기다리기 전에 불립니다. 멈춰 둔 요청을 풀어야 종료가 끝납니다.
  @EventListener(ContextClosedEvent.class)
  void draining() {
    Glasspod.state("app.mode", "draining");
    faults.clearAll();
  }
}
