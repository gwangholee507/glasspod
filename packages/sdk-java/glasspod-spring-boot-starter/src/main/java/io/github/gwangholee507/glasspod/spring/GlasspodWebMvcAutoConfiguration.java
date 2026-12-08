package io.github.gwangholee507.glasspod.spring;

import io.github.gwangholee507.glasspod.Glasspod;
import jakarta.servlet.Filter;
import java.util.List;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.core.Ordered;
import org.springframework.web.servlet.DispatcherServlet;
import org.springframework.web.servlet.HandlerExceptionResolver;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/** Spring MVC 앱의 HTTP 요청을 세고, 컨트롤러에서 난 예외를 route와 함께 보냅니다. */
@AutoConfiguration
@ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
@ConditionalOnClass({Filter.class, DispatcherServlet.class})
@EnableConfigurationProperties(GlasspodProperties.class)
public class GlasspodWebMvcAutoConfiguration {
  // 다른 필터(인증 등)가 끝낸 요청도 세도록 앞쪽에 둡니다. 인코딩 필터 뒤입니다.
  static final int FILTER_ORDER = Ordered.HIGHEST_PRECEDENCE + 10;

  @Bean
  FilterRegistrationBean<GlasspodFilter> glasspodFilterRegistration(GlasspodProperties properties) {
    FilterRegistrationBean<GlasspodFilter> registration =
        new FilterRegistrationBean<>(
            new GlasspodFilter(Glasspod.httpRequests(), properties.getHttp().getExcludePaths()));
    registration.setOrder(FILTER_ORDER);
    return registration;
  }

  @Bean
  WebMvcConfigurer glasspodWebMvcConfigurer() {
    return new WebMvcConfigurer() {
      @Override
      public void addInterceptors(InterceptorRegistry registry) {
        // 앱의 인터셉터가 요청을 막아도 route를 알 수 있게 먼저 부릅니다.
        registry.addInterceptor(new GlasspodRouteInterceptor()).order(Ordered.HIGHEST_PRECEDENCE);
      }

      // HandlerExceptionResolver bean으로 두지 않습니다. Spring MVC 설정이 없는 앱에서는 그 bean 하나 때문에
      // DispatcherServlet의 기본 예외 처리가 사라집니다.
      @Override
      public void extendHandlerExceptionResolvers(List<HandlerExceptionResolver> resolvers) {
        resolvers.add(0, new GlasspodExceptionRecorder());
      }
    };
  }
}
