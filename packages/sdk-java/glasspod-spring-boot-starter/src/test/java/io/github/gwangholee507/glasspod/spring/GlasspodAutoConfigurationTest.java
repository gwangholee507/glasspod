package io.github.gwangholee507.glasspod.spring;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.test.context.FilteredClassLoader;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/** Spring MVC가 아닌 앱에 starter를 넣어도 앱이 뜨는지 확인합니다. */
class GlasspodAutoConfigurationTest {
  private final ApplicationContextRunner runner =
      new ApplicationContextRunner()
          .withConfiguration(
              AutoConfigurations.of(
                  GlasspodAutoConfiguration.class, GlasspodWebMvcAutoConfiguration.class));

  @Test
  void startsOnlyTheSdkWhenNotAWebApp() {
    runner.run(
        context -> {
          assertThat(context).hasNotFailed().hasSingleBean(GlasspodLifecycle.class);
          assertThat(context)
              .doesNotHaveBean(FilterRegistrationBean.class)
              .doesNotHaveBean(WebMvcConfigurer.class);
        });
  }

  @Test
  void startsWithoutServletAndSpringWebOnTheClasspath() {
    runner
        .withClassLoader(new FilteredClassLoader("jakarta.servlet", "org.springframework.web"))
        .run(context -> assertThat(context).hasNotFailed().hasSingleBean(GlasspodLifecycle.class));
  }
}
