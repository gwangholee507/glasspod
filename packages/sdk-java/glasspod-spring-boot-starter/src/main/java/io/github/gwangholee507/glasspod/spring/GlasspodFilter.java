package io.github.gwangholee507.glasspod.spring;

import io.github.gwangholee507.glasspod.Glasspod;
import io.github.gwangholee507.glasspod.HttpRequests;
import jakarta.servlet.AsyncEvent;
import jakarta.servlet.AsyncListener;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import org.springframework.util.AntPathMatcher;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * 요청을 세고, 5xx로 끝난 요청의 예외를 보냅니다(docs/guides/T31.md 결정 15, 17).
 * SDK의 문제는 삼키고, 앱의 예외와 응답은 그대로 둡니다.
 */
final class GlasspodFilter extends OncePerRequestFilter {
  /** 이 요청의 기록입니다. 인터셉터가 route를 적습니다. */
  static final String REQUEST_ATTRIBUTE = GlasspodFilter.class.getName() + ".request";

  /** 컨트롤러에서 난 예외입니다. GlasspodExceptionRecorder가 적습니다. */
  static final String ERROR_ATTRIBUTE = GlasspodFilter.class.getName() + ".error";

  private final HttpRequests requests;
  private final List<String> excludePaths;
  private final AntPathMatcher matcher = new AntPathMatcher();

  GlasspodFilter(HttpRequests requests, List<String> excludePaths) {
    this.requests = requests;
    this.excludePaths = List.copyOf(excludePaths);
  }

  @Override
  protected boolean shouldNotFilter(HttpServletRequest request) {
    // WebSocket 연결 요청은 HTTP 요청으로 세지 않습니다(Node의 Express 미들웨어에도 오지 않습니다).
    if ("websocket".equalsIgnoreCase(request.getHeader("Upgrade"))) {
      return true;
    }
    String uri = request.getRequestURI();
    String context = request.getContextPath();
    String path = uri.startsWith(context) ? uri.substring(context.length()) : uri;
    return excludePaths.stream().anyMatch(pattern -> matcher.match(pattern, path));
  }

  @Override
  protected void doFilterInternal(
      HttpServletRequest request, HttpServletResponse response, FilterChain chain)
      throws ServletException, IOException {
    HttpRequests.Tracked tracked = requests.begin(request.getMethod());
    request.setAttribute(REQUEST_ATTRIBUTE, tracked);
    Throwable thrown = null;
    try {
      chain.doFilter(request, response);
    } catch (Throwable error) {
      thrown = error;
      throw error;
    } finally {
      finishOrWait(tracked, request, response, thrown);
    }
  }

  private void finishOrWait(
      HttpRequests.Tracked tracked,
      HttpServletRequest request,
      HttpServletResponse response,
      Throwable thrown) {
    try {
      if (thrown == null && request.isAsyncStarted()) {
        // 비동기 요청은 끝날 때 셉니다.
        request.getAsyncContext().addListener(new Completion(tracked, request, response));
        return;
      }
      finish(tracked, request, response.getStatus(), thrown);
    } catch (Throwable error) {
      // 기록을 남겨 두면 진행 중인 요청으로 계속 보이므로 끝냅니다.
      tracked.finish(false);
      logger.debug("glasspod filter failed", error);
    }
  }

  private void finish(
      HttpRequests.Tracked tracked, HttpServletRequest request, int status, Throwable thrown) {
    // 응답을 받는 쪽이 끊은 것은 앱의 오류가 아닙니다.
    boolean failed = status >= 500 || (thrown != null && !isClientAbort(thrown));
    tracked.finish(failed);
    if (!failed) {
      return;
    }
    // 처리되어 5xx가 된 예외는 컨트롤러에서 적어 둔 것, 처리되지 않은 예외는 밖으로 나가는 것입니다.
    Throwable error =
        request.getAttribute(ERROR_ATTRIBUTE) instanceof Throwable recorded ? recorded : thrown;
    if (error == null || isClientAbort(error)) {
      return;
    }
    // Spring은 Error를 ServletException으로 감쌉니다. 원래 종류가 보이게 풉니다.
    if (error.getClass() == ServletException.class && error.getCause() != null) {
      error = error.getCause();
    }
    String route = tracked.route();
    Glasspod.exception(error, route == null ? null : Map.of("route", route));
  }

  private static boolean isClientAbort(Throwable error) {
    int depth = 0;
    for (Throwable next = error; next != null && depth < 10; next = next.getCause(), depth++) {
      // 서블릿 컨테이너에 기대지 않도록 이름으로 봅니다(Tomcat, Spring).
      String name = next.getClass().getSimpleName();
      if (name.equals("ClientAbortException") || name.equals("AsyncRequestNotUsableException")) {
        return true;
      }
    }
    return false;
  }

  private final class Completion implements AsyncListener {
    private final HttpRequests.Tracked tracked;
    private final HttpServletRequest request;
    private final HttpServletResponse response;

    Completion(
        HttpRequests.Tracked tracked, HttpServletRequest request, HttpServletResponse response) {
      this.tracked = tracked;
      this.request = request;
      this.response = response;
    }

    @Override
    public void onComplete(AsyncEvent event) {
      try {
        finish(tracked, request, response.getStatus(), null);
      } catch (Throwable error) {
        tracked.finish(false);
        logger.debug("glasspod filter failed", error);
      }
    }

    // 시간 초과와 오류 뒤에도 onComplete가 옵니다.
    @Override
    public void onTimeout(AsyncEvent event) {}

    @Override
    public void onError(AsyncEvent event) {}

    @Override
    public void onStartAsync(AsyncEvent event) {
      // 다시 비동기를 시작하면 리스너를 새로 걸어야 합니다.
      event.getAsyncContext().addListener(this);
    }
  }
}
