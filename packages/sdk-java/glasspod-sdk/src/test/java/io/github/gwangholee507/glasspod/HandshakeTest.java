package io.github.gwangholee507.glasspod;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

/**
 * 서버는 Origin이 있는 /agent 접속을 Glasspod-Sdk 헤더가 없으면 브라우저로 보고 거절합니다(docs/guides/T38.md). 이 SDK는 그 헤더를
 * 보내지 않으므로, JDK WebSocket이 Origin을 붙이지 않는 것에 기대고 있습니다.
 */
class HandshakeTest {
  @Test
  void sendsNoOriginHeader() throws Exception {
    try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
      server.setSoTimeout(5000);
      CompletableFuture<List<String>> headers = CompletableFuture.supplyAsync(() -> read(server));

      JdkTransport.factory(Duration.ofSeconds(5))
          .connect(
              URI.create("ws://127.0.0.1:" + server.getLocalPort() + "/agent"), new Ignored());

      List<String> lines = headers.get(10, TimeUnit.SECONDS);
      assertThat(lines).anyMatch(line -> line.startsWith("upgrade:"));
      assertThat(lines)
          .noneMatch(
              line -> line.startsWith("origin:") || line.startsWith("sec-websocket-origin:"));
    }
  }

  /** 업그레이드 요청의 줄을 소문자로 읽고 접속은 받지 않고 끊습니다. */
  private static List<String> read(ServerSocket server) {
    try (Socket socket = server.accept()) {
      BufferedReader in =
          new BufferedReader(
              new InputStreamReader(socket.getInputStream(), StandardCharsets.ISO_8859_1));
      List<String> lines = new ArrayList<>();
      String line;
      while ((line = in.readLine()) != null && !line.isEmpty()) {
        lines.add(line.toLowerCase(Locale.ROOT));
      }
      return lines;
    } catch (IOException e) {
      throw new IllegalStateException(e);
    }
  }

  private static final class Ignored implements Transport.Listener {
    @Override
    public void text(String message) {}

    @Override
    public void closed(int code, String reason) {}

    @Override
    public void failed(Throwable error) {}
  }
}
