package io.github.gwangholee507.glasspod;

import java.net.URI;
import java.util.concurrent.CompletableFuture;

/** WebSocket 하나입니다. 연결 상태의 규칙(Connection)을 실제 소켓 없이 테스트하려고 나눴습니다. */
interface Transport {
  /** 글 메시지 하나를 보냅니다. 앞의 보내기가 끝나기 전에 부르지 않습니다. */
  CompletableFuture<?> sendText(String text);

  /** 종료 코드를 보내고 닫기를 시작합니다. */
  CompletableFuture<?> close(int code);

  /** 인사 없이 바로 끊습니다. */
  void abort();

  /** 아무 스레드에서나 불립니다. */
  interface Listener {
    void text(String message);

    void closed(int code, String reason);

    void failed(Throwable error);
  }

  interface Factory {
    /** 열리면 끝나는 future를 돌려줍니다. */
    CompletableFuture<Transport> connect(URI url, Listener listener);
  }
}
