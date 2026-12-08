package io.github.gwangholee507.glasspod;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;

class ConfigTest {
  private static Map<String, String> valid() {
    Map<String, String> env = new HashMap<>();
    env.put("GLASSPOD_SERVER", " ws://glasspod-server.glasspod:8080/agent ");
    env.put("POD_NAME", "app-1");
    env.put("POD_NAMESPACE", "glasspod-demo");
    return env;
  }

  @Test
  void readsTheEnvironment() {
    Map<String, String> env = valid();
    env.put("GLASSPOD_TOKEN_FILE", "/var/run/secrets/glasspod/token");
    Config config = Config.read(env::get).config();

    assertThat(config.serverUrl().toString()).isEqualTo("ws://glasspod-server.glasspod:8080/agent");
    assertThat(config.tokenFile()).isEqualTo(Path.of("/var/run/secrets/glasspod/token"));
    assertThat(config.label()).isEqualTo("ws://glasspod-server.glasspod:8080/agent");
  }

  @Test
  void collectsEveryProblem() {
    assertThat(Config.read(name -> null).problems())
        .containsExactly(
            "GLASSPOD_SERVER is not set", "POD_NAME is not set", "POD_NAMESPACE is not set");

    Map<String, String> env = valid();
    env.put("GLASSPOD_SERVER", "http://server/agent");
    env.put("GLASSPOD_TOKEN_FILE", "token");
    assertThat(Config.read(env::get).problems())
        .containsExactly(
            "GLASSPOD_SERVER must start with ws:// or wss://",
            "GLASSPOD_TOKEN_FILE must be an absolute path");

    env = valid();
    env.put("GLASSPOD_SERVER", "ws://server/agent#x");
    assertThat(Config.read(env::get).problems())
        .containsExactly("GLASSPOD_SERVER must not contain #");
  }

  @Test
  void leavesUserInfoOutOfTheLabel() {
    Map<String, String> env = valid();
    env.put("GLASSPOD_SERVER", "wss://user:secret@server/agent?key=secret");

    assertThat(Config.read(env::get).config().label()).isEqualTo("wss://server/agent");
  }
}
