package io.github.gwangholee507.glasspod.spring;

import io.github.gwangholee507.glasspod.AppInfo;
import io.github.gwangholee507.glasspod.Glasspod;
import org.springframework.context.SmartLifecycle;
import org.springframework.core.env.Environment;

/**
 * 가장 낮은 단계라 먼저 시작하고 가장 늦게 멈춥니다. 웹 서버가 남은 요청을 마친 뒤(graceful shutdown)에
 * 멈춰야 그 요청의 event를 보낼 수 있습니다.
 */
final class GlasspodLifecycle implements SmartLifecycle {
  static final int PHASE = Integer.MIN_VALUE + 1000;

  private final GlasspodProperties properties;
  private final Environment environment;
  private volatile boolean running;

  GlasspodLifecycle(GlasspodProperties properties, Environment environment) {
    this.properties = properties;
    this.environment = environment;
  }

  @Override
  public void start() {
    // 환경변수를 Spring을 거쳐 읽습니다. 테스트나 설정 파일에서도 같은 이름으로 줄 수 있습니다.
    Glasspod.start(app(), environment::getProperty);
    running = true;
  }

  @Override
  public void stop() {
    running = false;
    Glasspod.stop();
  }

  @Override
  public boolean isRunning() {
    return running;
  }

  @Override
  public int getPhase() {
    return PHASE;
  }

  private AppInfo app() {
    String name = properties.getApp().getName();
    if (name == null || name.isBlank()) {
      name = environment.getProperty("spring.application.name");
    }
    return name == null || name.isBlank()
        ? null
        : new AppInfo(name, properties.getApp().getVersion());
  }
}
