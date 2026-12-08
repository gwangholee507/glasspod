package io.github.gwangholee507.glasspod;

import java.util.function.BiConsumer;

/**
 * 처리되지 않은 예외를 지켜봅니다(design.md 5.1, docs/guides/T31.md 결정 14).
 * 앱이 둔 기본 처리기를 감싸 먼저 보고한 뒤 그대로 부릅니다. 없었으면 JVM이 하던 대로 출력합니다.
 * 그래서 앱의 종료 동작은 바뀌지 않습니다.
 */
final class CrashHandler implements Thread.UncaughtExceptionHandler {
  private final Thread.UncaughtExceptionHandler previous;
  private volatile BiConsumer<Thread, Throwable> report;

  private CrashHandler(
      Thread.UncaughtExceptionHandler previous, BiConsumer<Thread, Throwable> report) {
    this.previous = previous;
    this.report = report;
  }

  static CrashHandler install(BiConsumer<Thread, Throwable> report) {
    CrashHandler handler = new CrashHandler(Thread.getDefaultUncaughtExceptionHandler(), report);
    Thread.setDefaultUncaughtExceptionHandler(handler);
    return handler;
  }

  /** 보고를 끕니다. 그 사이 앱이 다른 처리기를 두었으면 그것은 건드리지 않습니다. */
  void uninstall() {
    report = null;
    if (Thread.getDefaultUncaughtExceptionHandler() == this) {
      Thread.setDefaultUncaughtExceptionHandler(previous);
    }
  }

  @Override
  public void uncaughtException(Thread thread, Throwable error) {
    BiConsumer<Thread, Throwable> current = report;
    if (current != null) {
      // 여기서 난 예외는 원래 예외를 가리므로 모두 막습니다.
      Log.guard(() -> current.accept(thread, error));
    }
    if (previous != null) {
      previous.uncaughtException(thread, error);
    } else {
      // 기본 처리기가 없을 때 JVM이 하는 출력과 같습니다.
      System.err.print("Exception in thread \"" + thread.getName() + "\" ");
      error.printStackTrace(System.err);
    }
  }
}
