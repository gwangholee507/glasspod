package io.github.gwangholee507.glasspod.demo;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/** 고장 스위치의 값을 쿼리 문자열에서 읽습니다(docs/guides/T39.md '고장 스위치'). */
final class FaultParams {
  /** 값이 정수가 아니거나 범위를 벗어났습니다. 관리 API는 400으로 답합니다. */
  static class InvalidValueException extends RuntimeException {
    InvalidValueException(String message) {
      super(message);
    }
  }

  private final Map<String, String> values;

  private FaultParams(Map<String, String> values) {
    this.values = values;
  }

  /** rawQuery는 URL의 ? 뒤 부분이고 없으면 null입니다. 같은 이름이 두 번 오면 잘못된 값입니다. */
  static FaultParams parse(String rawQuery) {
    Map<String, String> values = new HashMap<>();
    if (rawQuery != null) {
      for (String pair : rawQuery.split("&")) {
        int equals = pair.indexOf('=');
        String name = decode(equals < 0 ? pair : pair.substring(0, equals));
        String value = equals < 0 ? "" : decode(pair.substring(equals + 1));
        if (values.put(name, value) != null) {
          throw new InvalidValueException(name + " is given more than once");
        }
      }
    }
    return new FaultParams(values);
  }

  int integer(String name, int fallback, int min, int max) {
    String raw = values.get(name);
    if (raw == null || raw.isBlank()) {
      return fallback;
    }
    try {
      int value = Integer.parseInt(raw.trim());
      if (value >= min && value <= max) {
        return value;
      }
    } catch (NumberFormatException notANumber) {
      // 아래에서 같은 문구로 답합니다.
    }
    throw new InvalidValueException(
        name + " must be an integer from " + min + " to " + max + " (got \"" + raw + "\")");
  }

  Faults.CrashKind crashKind() {
    String raw = values.get("kind");
    if (raw == null || raw.isBlank() || raw.equals("exit")) {
      return Faults.CrashKind.EXIT;
    }
    if (raw.equals("halt")) {
      return Faults.CrashKind.HALT;
    }
    throw new InvalidValueException("kind must be \"exit\" or \"halt\" (got \"" + raw + "\")");
  }

  private static String decode(String text) {
    try {
      return URLDecoder.decode(text, StandardCharsets.UTF_8);
    } catch (IllegalArgumentException badEscape) {
      throw new InvalidValueException("the query string is not valid");
    }
  }
}
