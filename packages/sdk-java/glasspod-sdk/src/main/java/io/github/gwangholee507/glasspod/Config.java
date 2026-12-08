package io.github.gwangholee507.glasspod;

import java.net.URI;
import java.net.URISyntaxException;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.Function;

/**
 * SDK 설정입니다. 환경에 따라 달라지는 값은 Node SDK와 같은 환경변수에서 읽습니다(design.md 8장).
 * 문제가 있으면 SDK를 끄고 앱은 그대로 둡니다. 그래서 예외를 던지지 않고 문제 목록을 돌려줍니다.
 * tokenFile은 없으면 null입니다.
 */
record Config(URI serverUrl, String namespace, String podName, Path tokenFile) {
  /** problems가 비어 있지 않으면 config는 null입니다. */
  record Result(Config config, List<String> problems) {}

  static Result read(Function<String, String> env) {
    List<String> problems = new ArrayList<>();
    String server = value(env, "GLASSPOD_SERVER");
    URI url = null;
    if (server == null) {
      problems.add("GLASSPOD_SERVER is not set");
    } else {
      url = serverUrl(server, problems);
    }
    String podName = value(env, "POD_NAME");
    if (podName == null) {
      problems.add("POD_NAME is not set");
    }
    String namespace = value(env, "POD_NAMESPACE");
    if (namespace == null) {
      problems.add("POD_NAMESPACE is not set");
    }
    // 기본 ServiceAccount 토큰 경로로 대신하지 않습니다. 그 토큰은 audience가 쿠버네티스 API 서버입니다(T30).
    String token = value(env, "GLASSPOD_TOKEN_FILE");
    Path tokenFile = null;
    if (token != null) {
      try {
        tokenFile = Path.of(token);
      } catch (InvalidPathException invalid) {
        tokenFile = null;
      }
      if (tokenFile == null || !tokenFile.isAbsolute()) {
        problems.add("GLASSPOD_TOKEN_FILE must be an absolute path");
      }
    }
    if (!problems.isEmpty()) {
      return new Result(null, problems);
    }
    return new Result(new Config(url, namespace, podName, tokenFile), problems);
  }

  /** 앞뒤 공백을 지우고, 빈 값은 없는 것으로 봅니다. */
  private static String value(Function<String, String> env, String name) {
    String raw = env.apply(name);
    return raw == null || raw.isBlank() ? null : raw.strip();
  }

  private static URI serverUrl(String raw, List<String> problems) {
    URI url;
    try {
      url = new URI(raw);
    } catch (URISyntaxException invalid) {
      problems.add("GLASSPOD_SERVER is not a valid URL");
      return null;
    }
    String scheme = url.getScheme() == null ? "" : url.getScheme().toLowerCase(Locale.ROOT);
    if (!scheme.equals("ws") && !scheme.equals("wss")) {
      problems.add("GLASSPOD_SERVER must start with ws:// or wss://");
    } else if (url.getRawFragment() != null) {
      problems.add("GLASSPOD_SERVER must not contain #");
    } else if (url.getHost() == null) {
      // 이름에 _가 있어도 여기로 옵니다.
      problems.add("GLASSPOD_SERVER has no valid host name");
    }
    return url;
  }

  /** 로그에 쓰는 서버 주소입니다. 사용자 정보와 query는 뺍니다. */
  String label() {
    String port = serverUrl.getPort() < 0 ? "" : ":" + serverUrl.getPort();
    return serverUrl.getScheme() + "://" + serverUrl.getHost() + port + serverUrl.getRawPath();
  }
}
