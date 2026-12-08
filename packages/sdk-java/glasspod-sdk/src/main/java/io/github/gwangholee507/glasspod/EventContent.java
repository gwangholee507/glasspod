package io.github.gwangholee507.glasspod;

import java.util.List;

/**
 * seq, ts, count를 붙이기 전의 이벤트 내용입니다. message와 dataJson(JSON 객체 글), errorType은 없으면 null입니다.
 * data는 부른 때의 값을 글로 바꿔 둡니다.
 */
record EventContent(
    EventLevel level, String name, String message, String dataJson, String errorType) {
  /** 같은 이벤트인지 가르는 값입니다. name, level, message, data.errorType이 모두 같으면 같은 이벤트입니다. */
  List<String> key() {
    return List.of(
        name, level.wire(), message == null ? "" : message, errorType == null ? "" : errorType);
  }
}
