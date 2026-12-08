package io.github.gwangholee507.glasspod;

import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 예외와 event() 인자를 보낼 이벤트 내용으로 바꿉니다. 길이 상한은 Node SDK와 같습니다.
 * 앱이 넘긴 값은 무엇이든 받아들이고, 문제가 있으면 경고만 남깁니다. 예외를 던지지 않습니다.
 */
final class Reports {
  static final int MAX_MESSAGE_CHARS = 1000;
  static final int MAX_STACK_LINES = 50;
  static final int MAX_STACK_CHARS = 8000;
  static final int MAX_DATA_CHARS = 8192;
  // stack에 적는 원인 사슬의 길이입니다.
  private static final int MAX_CAUSES = 5;

  private Reports() {}

  /** data는 앱이 넘긴 값, extra는 SDK가 더하는 값(origin 등)입니다. 같은 키는 SDK 값이 이깁니다. */
  static EventContent exception(
      Throwable error, Map<String, ?> data, Map<String, Object> extra, Log.Once warnings) {
    String errorType = errorType(error);
    Map<String, Object> merged = new LinkedHashMap<>();
    if (data != null) {
      Map<String, Object> copy = copyData("exception", data, warnings);
      if (copy != null) {
        merged.putAll(copy);
      }
    }
    merged.put("errorType", errorType);
    String stack = stack(error);
    if (stack != null) {
      merged.put("stack", stack);
    }
    if (extra != null) {
      merged.putAll(extra);
    }
    String message = null;
    try {
      message = error.getMessage();
    } catch (Throwable ignored) {
      // 앱의 예외가 getMessage에서 던져도 나머지는 보냅니다.
    }
    if (message != null && message.isEmpty()) {
      message = null;
    }
    return new EventContent(
        EventLevel.ERROR,
        "exception",
        message == null ? null : truncate(message, MAX_MESSAGE_CHARS),
        Json.write(merged),
        errorType);
  }

  /** 보내면 안 되는 문제가 있으면 경고하고 null입니다. */
  static EventContent custom(
      String name, EventLevel level, String message, Map<String, ?> data, Log.Once warnings) {
    if (!Registry.isAppName(name)) {
      warnings.warn(
          "event:" + name + ":name",
          "event ignored: " + Registry.quote(name) + " " + Registry.APP_NAME_RULE);
      return null;
    }
    String dataJson = null;
    String errorType = null;
    if (data != null) {
      Map<String, Object> copy = copyData(name, data, warnings);
      if (copy != null) {
        dataJson = Json.write(copy);
        errorType = copy.get("errorType") instanceof String text ? text : null;
      }
    }
    return new EventContent(
        level == null ? EventLevel.INFO : level,
        name,
        message == null || message.isEmpty() ? null : truncate(message, MAX_MESSAGE_CHARS),
        dataJson,
        errorType);
  }

  /** 부른 때의 값을 복사합니다. 문제가 있으면 경고하고 null입니다(이벤트는 data 없이 보냄). */
  @SuppressWarnings("unchecked")
  static Map<String, Object> copyData(String name, Map<String, ?> data, Log.Once warnings) {
    try {
      return (Map<String, Object>) Json.parse(Json.write(data, MAX_DATA_CHARS));
    } catch (RuntimeException error) {
      warnings.warn(
          "data:" + name,
          "event \"" + name + "\" sent without data: data cannot be converted to JSON ("
              + Log.describe(error) + ")");
      return null;
    }
  }

  static String truncate(String text, int max) {
    return text.length() <= max ? text : text.substring(0, max) + "...";
  }

  private static String errorType(Throwable error) {
    String simple = error.getClass().getSimpleName();
    // 익명 클래스는 짧은 이름이 비어 있습니다.
    return simple.isEmpty() ? error.getClass().getName() : simple;
  }

  /**
   * JVM의 stack trace 모양이되, 상한 안에서 원인(Caused by)까지 남도록 예외마다 줄을 나눠 씁니다.
   * 그대로 자르면 Spring처럼 stack이 긴 앱에서는 원인이 늘 잘립니다.
   */
  static String stack(Throwable error) {
    try {
      List<Throwable> chain = new ArrayList<>();
      Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
      for (Throwable next = error;
          next != null && chain.size() < MAX_CAUSES && seen.add(next);
          next = next.getCause()) {
        chain.add(next);
      }
      // 예외마다 머리줄과 '... more' 줄을 뺀 만큼을 똑같이 나눕니다.
      int frames = (MAX_STACK_LINES - chain.size() * 2) / chain.size();
      StringBuilder out = new StringBuilder();
      for (int i = 0; i < chain.size(); i++) {
        Throwable current = chain.get(i);
        if (i > 0) {
          out.append("\nCaused by: ");
        }
        out.append(truncate(current.toString(), MAX_MESSAGE_CHARS));
        StackTraceElement[] elements = current.getStackTrace();
        for (int j = 0; j < Math.min(frames, elements.length); j++) {
          out.append("\n\tat ").append(elements[j]);
        }
        if (elements.length > frames) {
          out.append("\n\t... ").append(elements.length - frames).append(" more");
        }
      }
      return truncate(out.toString(), MAX_STACK_CHARS);
    } catch (Throwable broken) {
      return null;
    }
  }
}
