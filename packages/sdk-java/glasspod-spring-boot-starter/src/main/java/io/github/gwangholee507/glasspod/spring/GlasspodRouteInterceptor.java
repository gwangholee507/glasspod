package io.github.gwangholee507.glasspod.spring;

import io.github.gwangholee507.glasspod.HttpRequests;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.HandlerMapping;

/** 맞은 매핑 패턴(예: /orders/{id})을 요청 기록에 적습니다. 실제 경로에는 id와 개인 정보가 들어갈 수 있습니다. */
final class GlasspodRouteInterceptor implements HandlerInterceptor {
  @Override
  public boolean preHandle(
      HttpServletRequest request, HttpServletResponse response, Object handler) {
    DispatcherType type = request.getDispatcherType();
    // 오류 dispatch(/error)의 패턴이 원래 route를 덮지 않게 합니다.
    if ((type == DispatcherType.REQUEST || type == DispatcherType.ASYNC)
        && request.getAttribute(GlasspodFilter.REQUEST_ATTRIBUTE)
            instanceof HttpRequests.Tracked tracked
        && request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE) != null) {
      String pattern =
          String.valueOf(request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE));
      tracked.route(request.getContextPath() + pattern);
    }
    return true;
  }
}
