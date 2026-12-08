package io.github.gwangholee507.glasspod.spring;

import java.util.ArrayList;
import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Spring 설정으로 정하는 값입니다. 서버 주소와 Pod 정보는 배포 설정이라 Node 앱과 같은 환경변수
 * (GLASSPOD_SERVER, POD_NAME, POD_NAMESPACE, GLASSPOD_TOKEN_FILE)로 받습니다.
 */
@ConfigurationProperties("glasspod")
public class GlasspodProperties {
  private final App app = new App();
  private final Http http = new Http();

  public App getApp() {
    return app;
  }

  public Http getHttp() {
    return http;
  }

  public static class App {
    /** Glasspod에 보이는 앱 이름입니다. 없으면 spring.application.name을 씁니다. */
    private String name;

    private String version;

    public String getName() {
      return name;
    }

    public void setName(String name) {
      this.name = name;
    }

    public String getVersion() {
      return version;
    }

    public void setVersion(String version) {
      this.version = version;
    }
  }

  public static class Http {
    /** 세지 않을 경로입니다(Ant 패턴, 컨텍스트 경로 뺀 값). probe가 응답 시간을 흐리지 않게 합니다. */
    private List<String> excludePaths = new ArrayList<>(List.of("/actuator/**"));

    public List<String> getExcludePaths() {
      return excludePaths;
    }

    public void setExcludePaths(List<String> excludePaths) {
      this.excludePaths = excludePaths;
    }
  }
}
