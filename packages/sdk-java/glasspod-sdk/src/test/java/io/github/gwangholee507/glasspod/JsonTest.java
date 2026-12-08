package io.github.gwangholee507.glasspod;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class JsonTest {
  @Test
  void writesAndReadsBack() {
    Map<String, Object> value = new LinkedHashMap<>();
    // 따옴표, 역슬래시, 제어 문자, 짝이 있는 대리 문자와 없는 대리 문자
    value.put("text", "a\"b\\c\n\u0001 😀 \ud800");
    value.put("numbers", List.of(1, -2L, 1.5));
    value.put("array", new int[] {1, 2});
    value.put("none", null);
    value.put("nan", Double.NaN);
    String json = Json.write(value);

    assertThat(json).contains("\\u0001", "\\ud800", "😀", "\"nan\":null");
    Map<?, ?> parsed = (Map<?, ?>) Json.parse(json);
    assertThat(parsed.get("text")).isEqualTo("a\"b\\c\n\u0001 😀 \ud800");
    assertThat(parsed.get("numbers")).isEqualTo(List.of(1L, -2L, 1.5));
    assertThat(parsed.get("array")).isEqualTo(List.of(1L, 2L));
  }

  @Test
  void rejectsWhatItCannotWrite() {
    List<Object> self = new ArrayList<>();
    self.add(self);
    assertThatThrownBy(() -> Json.write(self)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Json.write(Map.of("at", new Object())))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Json.write(Map.of("long", "x".repeat(100)), 50))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void rejectsBrokenText() {
    for (String text :
        List.of("", "{", "{\"a\":}", "[1,]", "{a:1}", "01", "\"abc", "{} x", "[".repeat(100))) {
      assertThatThrownBy(() -> Json.parse(text))
          .as(text)
          .isInstanceOf(IllegalArgumentException.class);
    }
  }

  @Test
  void serverMessageNeedsItsRequiredFields() {
    for (String text :
        List.of(
            "[]",
            "{}",
            "{\"type\":\"bye\"}",
            "{\"type\":\"welcome\",\"metricsIntervalMs\":5000}",
            "{\"type\":\"welcome\",\"metricsIntervalMs\":0,\"maxEventsPerMinute\":1}",
            "{\"type\":\"welcome\",\"metricsIntervalMs\":1.5,\"maxEventsPerMinute\":1}",
            "{\"type\":\"reject\",\"reason\":\"\"}",
            "{\"type\":\"request\",\"id\":\"1\"}")) {
      assertThatThrownBy(() -> ServerMessage.parse(text))
          .as(text)
          .isInstanceOf(IllegalArgumentException.class);
    }
  }
}
