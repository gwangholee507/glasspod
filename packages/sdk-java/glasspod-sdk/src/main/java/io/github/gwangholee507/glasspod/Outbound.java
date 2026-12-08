package io.github.gwangholee507.glasspod;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import java.util.function.LongFunction;
import java.util.function.LongSupplier;

/**
 * 연결 하나의 보내기 대기열입니다. JDK WebSocket은 앞의 보내기가 끝나기 전에 다시 보내면 실패하므로
 * 한 번에 하나씩 넘깁니다. 앱 스레드(event)와 SDK 스레드(metrics, response)가 함께 부릅니다.
 */
final class Outbound {
  // 서버가 느려 읽지 못해도 메모리가 늘지 않게 합니다.
  static final int MAX_QUEUED = 1000;

  private final Transport transport;
  private final LongSupplier nextSeq;
  private final Consumer<Throwable> onFailure;
  private final ArrayDeque<String> queue = new ArrayDeque<>();
  private final List<CompletableFuture<Void>> waiting = new ArrayList<>();
  private boolean sending;
  private boolean closed;

  Outbound(Transport transport, LongSupplier nextSeq, Consumer<Throwable> onFailure) {
    this.transport = transport;
    this.nextSeq = nextSeq;
    this.onFailure = onFailure;
  }

  /**
   * build는 이번 메시지의 seq를 받아 메시지를 만듭니다. 받았으면 그 seq, 닫혔거나 가득 찼으면 -1입니다.
   * seq를 여기서 붙여야 보낸 순서대로 늘어납니다(design.md 7.2). 받지 않으면 seq도 쓰지 않습니다.
   */
  synchronized long send(LongFunction<String> build) {
    if (closed || queue.size() >= MAX_QUEUED) {
      return -1;
    }
    long seq = nextSeq.getAsLong();
    queue.addLast(build.apply(seq));
    pump();
    return seq;
  }

  /** 지금까지 받은 것을 모두 소켓에 넘겼거나 닫히면 끝나는 future입니다. */
  synchronized CompletableFuture<Void> drained() {
    if (closed || (!sending && queue.isEmpty())) {
      return CompletableFuture.completedFuture(null);
    }
    CompletableFuture<Void> future = new CompletableFuture<>();
    waiting.add(future);
    return future;
  }

  /** 남은 것을 버리고 더 받지 않습니다. */
  synchronized void close() {
    closed = true;
    queue.clear();
    release();
  }

  private void pump() {
    while (!sending && !closed && !queue.isEmpty()) {
      String next = queue.removeFirst();
      sending = true;
      CompletableFuture<?> result;
      try {
        result = transport.sendText(next);
      } catch (Throwable error) {
        fail(error);
        return;
      }
      if (result.isDone() && !result.isCompletedExceptionally()) {
        sending = false;
        continue;
      }
      result.whenComplete((ignored, error) -> completed(error));
    }
    if (!sending && queue.isEmpty()) {
      release();
    }
  }

  private synchronized void completed(Throwable error) {
    sending = false;
    if (error != null) {
      fail(error);
      return;
    }
    pump();
  }

  private void fail(Throwable error) {
    sending = false;
    if (closed) {
      return;
    }
    close();
    onFailure.accept(error);
  }

  private void release() {
    List<CompletableFuture<Void>> done = new ArrayList<>(waiting);
    waiting.clear();
    done.forEach(future -> future.complete(null));
  }
}
