package io.github.gwangholee507.glasspod.spring;

import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.core.env.Environment;

/** 의존성만 넣으면 SDK를 시작하고 멈춥니다. 설정이 없으면 SDK는 경고 한 줄을 남기고 꺼집니다. */
@AutoConfiguration
@EnableConfigurationProperties(GlasspodProperties.class)
public class GlasspodAutoConfiguration {
  @Bean
  GlasspodLifecycle glasspodLifecycle(GlasspodProperties properties, Environment environment) {
    return new GlasspodLifecycle(properties, environment);
  }
}
