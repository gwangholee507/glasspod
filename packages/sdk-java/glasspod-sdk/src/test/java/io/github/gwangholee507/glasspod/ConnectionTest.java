package io.github.gwangholee507.glasspod;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/** 실제 소켓 대신 가짜 Transport로 연결 규칙을 봅니다. */
class ConnectionTest {
  private static final class FakeSocket implements Transport {
    final Transport.Listener listener;
    final List<String> sent = new CopyOnWriteArrayList<>();
    volatile Integer closedWith;
    volatile boolean aborted;

    FakeSocket(Transport.Listener listener) {
      this.listener = listener;
    }

    @Override
    public CompletableFuture<?> sendText(String text) {
      sent.add(text);
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<?> close(int code) {
      closedWith = code;
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public void abort() {
      aborted = true;
    }

    Map<?, ?> message(int index) {
      return (Map<?, ?>) Json.parse(sent.get(index));
    }
  }

  private final ScheduledExecutorService executor = Executors.newSingleThreadScheduledExecutor();
  private final LinkedBlockingQueue<FakeSocket> sockets = new LinkedBlockingQueue<>();
  private final List<String> calls = new CopyOnWriteArrayList<>();
  private final AtomicLong seq = new AtomicLong();
  private final AtomicLong tokens = new AtomicLong();
  private final Connection connection =
      new Connection(
          new Config(URI.create("ws://server/agent"), "ns", "pod-1", null),
          new Connection.Identity(
              "0.0.0",
              "ns",
              "pod-1",
              "instance",
              null,
              List.of("snapshot"),
              () -> "token-" + tokens.incrementAndGet()),
          seq::getAndIncrement,
          (url, listener) -> {
            FakeSocket socket = new FakeSocket(listener);
            sockets.add(socket);
            return CompletableFuture.completedFuture(socket);
          },
          executor,
          () -> System.nanoTime() / 1_000_000,
          new Connection.Handlers() {
            @Override
            public void connected(ServerMessage.Welcome welcome) {
              calls.add("connected");
            }

            @Override
            public void disconnected() {
              calls.add("disconnected");
            }

            @Override
            public void request(ServerMessage.Request request) {
              calls.add("request " + request.id());
            }
          });

  @AfterEach
  void shutDown() {
    executor.shutdownNow();
  }

  private FakeSocket nextSocket() throws InterruptedException {
    FakeSocket socket = sockets.poll(5, TimeUnit.SECONDS);
    assertThat(socket).as("a new connection").isNotNull();
    return socket;
  }

  private static void await(BooleanSupplier condition) throws InterruptedException {
    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(8);
    while (!condition.getAsBoolean()) {
      assertThat(System.nanoTime()).as("timed out").isLessThan(deadline);
      Thread.sleep(10);
    }
  }

  private static final String WELCOME =
      "{\"type\":\"welcome\",\"metricsIntervalMs\":5000,\"maxEventsPerMinute\":120}";

  @Test
  void sendsHelloThenIsConnectedAfterWelcomeAndClosesWith1000() throws Exception {
    connection.start();
    FakeSocket socket = nextSocket();
    await(() -> socket.sent.size() == 1);
    assertThat(socket.message(0).get("type")).isEqualTo("hello");
    assertThat(socket.message(0).get("token")).isEqualTo("token-1");
    // welcome 전에는 보내지 않고 seq도 쓰지 않습니다.
    assertThat(connection.send(number -> "{}")).isEqualTo(-1);
    // welcome 전의 request는 무시합니다.
    socket.listener.text("{\"type\":\"request\",\"id\":\"early\",\"action\":\"snapshot\"}");

    socket.listener.text(WELCOME);
    socket.listener.text("{\"type\":\"request\",\"id\":\"1\",\"action\":\"snapshot\"}");
    await(() -> calls.size() == 2);
    assertThat(calls).containsExactly("connected", "request 1");
    assertThat(connection.send(number -> "{\"seq\":" + number + "}")).isEqualTo(1);

    connection.stop(1000);
    assertThat(socket.closedWith).isEqualTo(1000);
    assertThat(socket.aborted).isFalse();
    assertThat(calls).last().isEqualTo("disconnected");
    assertThat(sockets.poll(2500, TimeUnit.MILLISECONDS)).as("no reconnect").isNull();
  }

  @Test
  void retriesAfterRejectAndReadsTheTokenAgain() throws Exception {
    connection.start();
    FakeSocket first = nextSocket();
    await(() -> first.sent.size() == 1);
    first.listener.text("{\"type\":\"reject\",\"reason\":\"token-invalid\"}");
    first.listener.closed(1008, "token-invalid");

    FakeSocket second = nextSocket();
    await(() -> second.sent.size() == 1);
    assertThat(second.message(0).get("token")).isEqualTo("token-2");
    assertThat(second.message(0).get("seq")).isEqualTo(1L);
    assertThat(calls).isEmpty();
    // 서버가 닫는 중이면 인사를 마치도록 끊지 않습니다.
    assertThat(first.aborted).isFalse();
    // 끝난 소켓에서 늦게 온 것은 무시합니다.
    first.listener.text(WELCOME);
    second.listener.text(WELCOME);
    await(() -> calls.size() == 1);
    connection.stop(1000);
  }

  @Test
  void dropsASilentConnectionAndConnectsAgain() throws Exception {
    connection.start();
    FakeSocket first = nextSocket();
    await(() -> first.sent.size() == 1);
    first.listener.text(
        "{\"type\":\"welcome\",\"metricsIntervalMs\":5000,\"maxEventsPerMinute\":120,"
            + "\"heartbeatIntervalMs\":1000}");

    await(() -> first.aborted);
    assertThat(calls).containsExactly("connected", "disconnected");
    nextSocket();
    connection.stop(1000);
  }

  @Test
  void sendsOneAtATime() {
    List<CompletableFuture<Void>> pending = new CopyOnWriteArrayList<>();
    List<String> wire = new CopyOnWriteArrayList<>();
    Transport slow =
        new Transport() {
          @Override
          public CompletableFuture<?> sendText(String text) {
            wire.add(text);
            CompletableFuture<Void> future = new CompletableFuture<>();
            pending.add(future);
            return future;
          }

          @Override
          public CompletableFuture<?> close(int code) {
            return CompletableFuture.completedFuture(null);
          }

          @Override
          public void abort() {}
        };
    List<Throwable> failures = new CopyOnWriteArrayList<>();
    Outbound outbound = new Outbound(slow, seq::getAndIncrement, failures::add);

    outbound.send(number -> "a" + number);
    outbound.send(number -> "b" + number);
    CompletableFuture<Void> drained = outbound.drained();
    assertThat(wire).containsExactly("a0");

    pending.get(0).complete(null);
    assertThat(wire).containsExactly("a0", "b1");
    assertThat(drained).isNotDone();
    pending.get(1).complete(null);
    assertThat(drained).isDone();

    // 서버가 읽지 않아도 쌓이는 양에는 상한이 있습니다.
    for (int i = 0; i < Outbound.MAX_QUEUED + 1; i++) {
      outbound.send(number -> "x");
    }
    assertThat(outbound.send(number -> "y")).isEqualTo(-1);
    pending.get(2).completeExceptionally(new IllegalStateException("broken"));
    assertThat(failures).hasSize(1);
    assertThat(outbound.drained()).isDone();
  }
}
