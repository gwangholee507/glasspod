package io.github.gwangholee507.glasspod;

import java.util.Map;

/**
 * 서버가 SDK로 보내는 메시지입니다(design.md 7.3). 필수 필드와 값의 범위는
 * packages/protocol/schema/server-message.schema.json을 따르고, 모르는 필드는 무시합니다.
 */
sealed interface ServerMessage {
  /** heartbeatIntervalMs가 없으면 null입니다. */
  record Welcome(long metricsIntervalMs, long maxEventsPerMinute, Long heartbeatIntervalMs)
      implements ServerMessage {}

  record Reject(String reason) implements ServerMessage {}

  record Request(String id, String action) implements ServerMessage {}

  record Heartbeat() implements ServerMessage {}

  /** 맞지 않는 메시지면 이유를 담은 IllegalArgumentException입니다. */
  static ServerMessage parse(String text) {
    if (!(Json.parse(text) instanceof Map<?, ?> map)) {
      throw new IllegalArgumentException("not a JSON object");
    }
    String type = text(map, "type");
    return switch (type) {
      case "welcome" -> new Welcome(
          integer(map, "metricsIntervalMs", 1),
          integer(map, "maxEventsPerMinute", 0),
          map.containsKey("heartbeatIntervalMs") ? integer(map, "heartbeatIntervalMs", 1) : null);
      case "reject" -> new Reject(text(map, "reason"));
      case "request" -> new Request(text(map, "id"), text(map, "action"));
      case "heartbeat" -> new Heartbeat();
      default -> throw new IllegalArgumentException("unknown type");
    };
  }

  private static String text(Map<?, ?> map, String name) {
    if (map.get(name) instanceof String value && !value.isEmpty()) {
      return value;
    }
    throw new IllegalArgumentException(name + " must be a non-empty string");
  }

  private static long integer(Map<?, ?> map, String name, long minimum) {
    if (map.get(name) instanceof Number number) {
      double value = number.doubleValue();
      if (value == Math.rint(value) && value >= minimum) {
        return number.longValue();
      }
    }
    throw new IllegalArgumentException(name + " must be an integer >= " + minimum);
  }
}
