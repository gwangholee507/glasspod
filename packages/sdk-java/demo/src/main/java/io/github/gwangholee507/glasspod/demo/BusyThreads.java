package io.github.gwangholee507.glasspod.demo;

import io.github.gwangholee507.glasspod.Glasspod;
import org.apache.tomcat.util.threads.ThreadPoolExecutor;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.tomcat.TomcatWebServer;
import org.springframework.boot.web.server.servlet.context.ServletWebServerInitializedEvent;
import org.springframework.context.ApplicationListener;
import org.springframework.stereotype.Component;

/**
 * 요청을 처리 중인 Tomcat 스레드 수를 app.threads.busy로 보냅니다. SDK에는 풀 지표가 없어 앱이 직접 등록합니다.
 * 요청 스레드가 모두 막혀도 SDK는 자기 스레드에서 이 값을 읽어 보냅니다. demo.app-gauges=false면 보내지 않습니다.
 */
@Component
class BusyThreads implements ApplicationListener<ServletWebServerInitializedEvent> {
  private static final Logger log = LoggerFactory.getLogger(BusyThreads.class);

  private final boolean enabled;

  BusyThreads(@Value("${demo.app-gauges}") boolean enabled) {
    this.enabled = enabled;
  }

  @Override
  public void onApplicationEvent(ServletWebServerInitializedEvent event) {
    // 관리 포트를 따로 두면(management.server.port) 관리 서버의 이벤트도 옵니다. 요청을 받는 주 서버의 풀만 셉니다.
    if (!enabled || event.getApplicationContext().getServerNamespace() != null) {
      return;
    }
    if (event.getWebServer() instanceof TomcatWebServer tomcat
        && tomcat.getTomcat().getConnector().getProtocolHandler().getExecutor()
            instanceof ThreadPoolExecutor pool) {
      Glasspod.gauge("app.threads.busy", pool::getActiveCount);
    } else {
      log.warn("app.threads.busy is not sent: no Tomcat thread pool");
    }
  }
}
