package io.github.gwangholee507.glasspod;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** SDK가 서버로 보내는 메시지를 만듭니다(design.md 7.3). */
final class Messages {
  /** 프로토콜 버전입니다. packages/protocol의 PROTOCOL_VERSION과 같고, 계약 테스트가 확인합니다. */
  static final int PROTOCOL_VERSION = 1;

  /** 지표 하나입니다. counter면 누적값입니다. */
  record Metric(String name, boolean counter, Number value) {
    static Metric gauge(String name, Number value) {
      return new Metric(name, false, value);
    }

    static Metric counter(String name, Number value) {
      return new Metric(name, true, value);
    }
  }

  /** response에서 seq, ts, replyTo를 뺀 내용입니다. 성공이면 data, 실패면 error가 있습니다. */
  record Answer(boolean ok, Map<String, Object> data, String error) {}

  private Messages() {}

  private static Map<String, Object> envelope(String type, long seq, long ts) {
    Map<String, Object> message = new LinkedHashMap<>();
    message.put("type", type);
    message.put("seq", seq);
    message.put("ts", ts);
    return message;
  }

  static String hello(
      long seq,
      long ts,
      String sdkVersion,
      String namespace,
      String podName,
      String instanceId,
      AppInfo app,
      List<String> capabilities,
      String token) {
    Map<String, Object> message = envelope("hello", seq, ts);
    message.put("protocol", PROTOCOL_VERSION);
    message.put("sdk", ordered("lang", "java", "version", sdkVersion));
    message.put("pod", ordered("namespace", namespace, "name", podName));
    message.put("instanceId", instanceId);
    if (app != null) {
      Map<String, Object> value = new LinkedHashMap<>();
      value.put("name", app.name());
      if (app.version() != null) {
        value.put("version", app.version());
      }
      message.put("app", value);
    }
    message.put("capabilities", capabilities);
    if (token != null) {
      message.put("token", token);
    }
    return Json.write(message);
  }

  static String metrics(long seq, long ts, List<Metric> metrics) {
    List<Object> values = new ArrayList<>(metrics.size());
    for (Metric metric : metrics) {
      Map<String, Object> value = new LinkedHashMap<>();
      value.put("name", metric.name());
      value.put("kind", metric.counter() ? "counter" : "gauge");
      value.put("value", metric.value());
      values.add(value);
    }
    Map<String, Object> message = envelope("metrics", seq, ts);
    message.put("values", values);
    return Json.write(message);
  }

  static String event(long seq, long ts, EventContent content, long count) {
    Map<String, Object> message = envelope("event", seq, ts);
    message.put("level", content.level().wire());
    message.put("name", content.name());
    if (content.message() != null) {
      message.put("message", content.message());
    }
    message.put("count", count);
    if (content.dataJson() != null) {
      message.put("data", new Json.Raw(content.dataJson()));
    }
    return Json.write(message);
  }

  static String response(long seq, long ts, String replyTo, Answer answer) {
    Map<String, Object> message = envelope("response", seq, ts);
    message.put("replyTo", replyTo);
    message.put("ok", answer.ok());
    if (answer.data() != null) {
      message.put("data", answer.data());
    }
    if (answer.error() != null) {
      message.put("error", answer.error());
    }
    return Json.write(message);
  }

  /** 정수인 값은 5.0이 아니라 5로 적히게 long으로 바꿉니다. */
  static Number plain(double value) {
    if (value == Math.rint(value) && Math.abs(value) <= 9_007_199_254_740_992.0) {
      return (long) value;
    }
    return value;
  }

  static Map<String, Object> ordered(String key1, Object value1, String key2, Object value2) {
    Map<String, Object> map = new LinkedHashMap<>();
    map.put(key1, value1);
    map.put(key2, value2);
    return map;
  }
}
