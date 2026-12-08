package io.github.gwangholee507.glasspod;

import java.lang.management.ManagementFactory;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;

/**
 * 서버의 request에 답할 내용을 만듭니다(design.md 7.3). v1의 요청은 snapshot 하나입니다.
 * 정보 조회만 합니다. 앱 상태를 바꾸는 요청은 만들지 않습니다.
 */
final class Snapshot {
  static final List<String> SUPPORTED_ACTIONS = List.of("snapshot");
  private static final int MAX_ACTION_CHARS = 100;

  private Snapshot() {}

  static Map<String, Object> data(
      Map<String, String> state,
      List<Map<String, Object>> inFlight,
      double uptimeSec,
      long heapUsedBytes) {
    Map<String, Object> data = new LinkedHashMap<>();
    data.put("state", state);
    data.put("inFlight", inFlight);
    data.put(
        "process",
        Messages.ordered(
            "uptimeSec", Messages.plain(uptimeSec), "heapUsedBytes", heapUsedBytes));
    return data;
  }

  static Map<String, Object> current(StateStore states, HttpRequests http) {
    return data(
        states.current(),
        http.inFlight(),
        ManagementFactory.getRuntimeMXBean().getUptime() / 1000.0,
        ManagementFactory.getMemoryMXBean().getHeapMemoryUsage().getUsed());
  }

  /** 모르는 action이거나 만들다 실패하면 ok: false입니다. */
  static Messages.Answer answer(String action, Supplier<Map<String, Object>> snapshot) {
    if (!"snapshot".equals(action)) {
      return new Messages.Answer(
          false,
          null,
          "unknown action: " + Json.write(Reports.truncate(action, MAX_ACTION_CHARS)));
    }
    try {
      return new Messages.Answer(true, snapshot.get(), null);
    } catch (Throwable error) {
      // 내부 오류 내용은 서버로 보내지 않습니다.
      Log.debug(() -> "snapshot failed: " + Log.describe(error));
      return new Messages.Answer(false, null, "snapshot failed");
    }
  }
}
