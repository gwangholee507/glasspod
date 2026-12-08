package io.github.gwangholee507.glasspod.spring;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.web.servlet.HandlerExceptionResolver;
import org.springframework.web.servlet.ModelAndView;

/**
 * 컨트롤러에서 난 예외를 기억만 하고 처리는 넘깁니다(null). 응답이 5xx로 끝나면 필터가 보냅니다.
 * 그래서 @ExceptionHandler나 Spring의 기본 처리는 그대로이고, 4xx로 바꾼 예외는 보내지 않습니다.
 */
final class GlasspodExceptionRecorder implements HandlerExceptionResolver {
  @Override
  public ModelAndView resolveException(
      HttpServletRequest request,
      HttpServletResponse response,
      Object handler,
      Exception exception) {
    request.setAttribute(GlasspodFilter.ERROR_ATTRIBUTE, exception);
    return null;
  }
}
