package io.github.gwangholee507.glasspod;

import java.lang.System.Logger.Level;
import java.util.HashSet;
import java.util.Set;
import java.util.function.Supplier;

/**
 * SDK 로그입니다. 앱의 로그 설정을 따르도록 JDK의 System.Logger(이름 glasspod)를 씁니다.
 * 중요한 것만 WARNING에 한 줄 남기고, 자세한 것은 DEBUG입니다(Spring Boot는 logging.level.glasspod=debug).
 */
final class Log {
  private static final System.Logger LOGGER = System.getLogger("glasspod");

  private Log() {}

  static void warn(String message) {
    try {
      LOGGER.log(Level.WARNING, "[glasspod] " + message);
    } catch (Throwable ignored) {
      // 로그를 남기지 못해도 앱에는 영향을 주지 않습니다.
    }
  }

  static void debug(Supplier<String> message) {
    try {
      if (LOGGER.isLoggable(Level.DEBUG)) {
        LOGGER.log(Level.DEBUG, "[glasspod] " + message.get());
      }
    } catch (Throwable ignored) {
      // 위와 같습니다.
    }
  }

  /** 예외에서 로그에 쓸 한 줄을 뽑습니다. */
  static String describe(Throwable error) {
    String message = error.getMessage();
    return message == null || message.isEmpty() ? error.getClass().getSimpleName() : message;
  }

  /** SDK 내부 오류가 앱이나 SDK 스레드의 다음 일을 멈추지 않게 막습니다(SDK 원칙). */
  static void guard(Runnable action) {
    try {
      action.run();
    } catch (Throwable error) {
      debug(() -> "internal error: " + describe(error));
    }
  }

  /** 같은 문제는 처음 한 번만 경고합니다. 기억하는 수에 상한을 두어 메모리가 늘지 않게 합니다. */
  static final class Once {
    private final Set<String> seen = new HashSet<>();
    private final int max;

    Once() {
      this(200);
    }

    Once(int max) {
      this.max = max;
    }

    void warn(String key, String message) {
      boolean first;
      synchronized (this) {
        first = seen.size() < max && seen.add(key);
      }
      if (first) {
        Log.warn(message);
      } else {
        Log.debug(() -> message);
      }
    }
  }
}
