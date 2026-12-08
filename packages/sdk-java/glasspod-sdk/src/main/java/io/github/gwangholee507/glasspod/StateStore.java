package io.github.gwangholee507.glasspod;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 개발자가 정한 상태 값입니다(design.md 7.3). 값이 바뀔 때만 state 이벤트를 만들고,
 * 지금 값은 snapshot의 state로 돌려줍니다.
 */
final class StateStore {
  static final int MAX_STATES = 100;
  static final int MAX_STATE_VALUE_CHARS = 200;

  private final Map<String, String> values = new LinkedHashMap<>();
  private final Log.Once warnings;

  StateStore(Log.Once warnings) {
    this.warnings = warnings;
  }

  /** 바뀌었으면 보낼 state 이벤트 내용을, 같거나 문제가 있으면 null을 돌려줍니다. */
  synchronized EventContent set(String name, String value) {
    if (!Registry.isAppName(name)) {
      warnings.warn(
          "state:" + name + ":name",
          "state ignored: " + Registry.quote(name) + " " + Registry.APP_NAME_RULE);
      return null;
    }
    if (value == null || value.length() > MAX_STATE_VALUE_CHARS) {
      warnings.warn(
          "state:" + name + ":value",
          "state ignored: \"" + name + "\": value must be a string of at most "
              + MAX_STATE_VALUE_CHARS + " characters");
      return null;
    }
    String from = values.get(name);
    if (value.equals(from)) {
      return null;
    }
    if (from == null && values.size() >= MAX_STATES) {
      warnings.warn(
          "state:limit",
          "state ignored: \"" + name + "\": at most " + MAX_STATES + " states can be registered");
      return null;
    }
    values.put(name, value);
    Map<String, Object> data = new LinkedHashMap<>();
    data.put("name", name);
    if (from != null) {
      data.put("from", from);
    }
    data.put("to", value);
    String message = name + ": " + (from == null ? value : from + " -> " + value);
    return new EventContent(EventLevel.INFO, "state", message, Json.write(data), null);
  }

  /** 지금 상태 값입니다. 처음 정한 순서입니다. */
  synchronized Map<String, String> current() {
    return new LinkedHashMap<>(values);
  }
}
