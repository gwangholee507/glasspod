package io.github.gwangholee507.glasspod;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;

/**
 * JDK 내장 java.net.http.WebSocket을 씁니다(의존성 없음). Origin을 붙이지 않습니다.
 * 동작상의 제약은 docs/guides/T31.md '사전 확인'에 있습니다.
 */
final class JdkTransport implements Transport {
  // 서버가 SDK에 보내는 메시지는 작습니다. 이보다 크면 버려 메모리가 늘지 않게 합니다.
  private static final int MAX_MESSAGE_CHARS = 1 << 20;

  private final WebSocket socket;

  private JdkTransport(WebSocket socket) {
    this.socket = socket;
  }

  static Factory factory(Duration connectTimeout) {
    // 클러스터 안의 서버에 바로 붙습니다. 앱의 HTTP 프록시 설정을 따르지 않습니다(Node SDK와 같음).
    HttpClient client =
        HttpClient.newBuilder()
            .proxy(HttpClient.Builder.NO_PROXY)
            .connectTimeout(connectTimeout)
            .build();
    return (URI url, Listener listener) ->
        client
            .newWebSocketBuilder()
            .connectTimeout(connectTimeout)
            .buildAsync(url, new Adapter(listener))
            .thenApply(JdkTransport::new);
  }

  @Override
  public CompletableFuture<?> sendText(String text) {
    return socket.sendText(text, true);
  }

  @Override
  public CompletableFuture<?> close(int code) {
    return socket.sendClose(code, "");
  }

  @Override
  public void abort() {
    socket.abort();
  }

  /** 나뉘어 오는 글 메시지를 모아 넘깁니다. JDK는 한 소켓의 콜백을 겹쳐 부르지 않습니다. */
  private static final class Adapter implements WebSocket.Listener {
    private final Listener listener;
    private final StringBuilder buffer = new StringBuilder();
    private boolean tooLong;

    Adapter(Listener listener) {
      this.listener = listener;
    }

    @Override
    public CompletionStage<?> onText(WebSocket socket, CharSequence data, boolean last) {
      Log.guard(
          () -> {
            if (!tooLong) {
              if (buffer.length() + data.length() > MAX_MESSAGE_CHARS) {
                tooLong = true;
                buffer.setLength(0);
              } else {
                buffer.append(data);
              }
            }
            if (last) {
              if (tooLong) {
                Log.debug(() -> "message ignored: too long");
              } else {
                listener.text(buffer.toString());
              }
              buffer.setLength(0);
              tooLong = false;
            }
          });
      socket.request(1);
      return null;
    }

    @Override
    public CompletionStage<?> onBinary(WebSocket socket, java.nio.ByteBuffer data, boolean last) {
      socket.request(1);
      return null;
    }

    @Override
    public CompletionStage<?> onClose(WebSocket socket, int code, String reason) {
      Log.guard(() -> listener.closed(code, reason));
      // null이면 JDK가 같은 코드로 답하고 닫습니다.
      return null;
    }

    @Override
    public void onError(WebSocket socket, Throwable error) {
      Log.guard(() -> listener.failed(error));
    }
  }
}
