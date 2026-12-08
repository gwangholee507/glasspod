package io.github.gwangholee507.glasspod;

import java.net.ConnectException;
import java.net.http.WebSocketHandshakeException;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.LongFunction;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * SDK와 서버 사이의 WebSocket 연결을 관리합니다(design.md 7.1, 7.4). 규칙은 Node SDK와 같습니다.
 * 연결 → hello → welcome을 거쳐 연결된 상태가 되고, 끊기면 재연결 간격대로 다시 붙습니다.
 * 연결 상태는 SDK 스레드에서만 바꿉니다. 소켓의 콜백은 그 스레드로 넘깁니다.
 */
final class Connection {
  // 열릴 때까지, hello를 보낸 뒤 welcome까지 기다리는 시간입니다.
  // 서버는 신원 확인에 5초까지 쓰므로(design.md 9장) welcome을 넉넉히 기다립니다.
  static final long OPEN_TIMEOUT_MS = 10_000;
  static final long WELCOME_TIMEOUT_MS = 10_000;
  private static final int CLOSE_NORMAL = 1000;

  /** SDK 스레드에서 불립니다. */
  interface Handlers {
    void connected(ServerMessage.Welcome welcome);

    void disconnected();

    void request(ServerMessage.Request request);
  }

  /** hello에 싣는 값입니다. app은 없으면 null, token은 소켓이 열릴 때마다 부르며 없으면 null을 돌려줍니다. */
  record Identity(
      String sdkVersion,
      String namespace,
      String podName,
      String instanceId,
      AppInfo app,
      List<String> capabilities,
      Supplier<String> token) {}

  private record Linked(Outbound outbound, ServerMessage.Welcome welcome) {}

  private final Config config;
  private final Identity identity;
  private final LongSupplier nextSeq;
  private final Transport.Factory transports;
  private final ScheduledExecutorService executor;
  private final LongSupplier steadyMs;
  private final Handlers handlers;

  // 연결된(welcome을 받은) 동안에만 값이 있습니다. 다른 스레드도 읽습니다.
  private volatile Linked linked;
  // 지금 열려 있는 소켓의 대기열입니다. stop()이 읽습니다.
  private Outbound outbound;
  private Transport transport;
  private boolean running;
  // 연결 시도마다 늘립니다. 끝난 소켓에서 늦게 온 콜백은 번호가 달라 무시됩니다.
  private long generation;
  // 제한 시간 또는 재연결 대기입니다. 한 번에 하나만 걸립니다.
  private ScheduledFuture<?> timer;
  private ScheduledFuture<?> livenessTimer;
  private LivenessWatch liveness;
  private boolean rejected;
  // 마지막 welcome 뒤로 연속해서 실패한 횟수입니다.
  private int failures;
  // 장애(연결이 안 되거나 끊긴 때부터 다음 welcome까지) 동안 경고를 이미 남겼는지입니다.
  private boolean outageReported;
  private final Set<String> reportedRejects = new HashSet<>();

  Connection(
      Config config,
      Identity identity,
      LongSupplier nextSeq,
      Transport.Factory transports,
      ScheduledExecutorService executor,
      LongSupplier steadyMs,
      Handlers handlers) {
    this.config = config;
    this.identity = identity;
    this.nextSeq = nextSeq;
    this.transports = transports;
    this.executor = executor;
    this.steadyMs = steadyMs;
    this.handlers = handlers;
  }

  /** 연결된 동안의 welcome 값입니다. 아니면 null입니다. */
  ServerMessage.Welcome welcome() {
    Linked current = linked;
    return current == null ? null : current.welcome();
  }

  /** 연결된 동안에만 보냅니다. 보냈으면 그 seq, 못 보냈으면 -1입니다. 아무 스레드에서나 부를 수 있습니다. */
  long send(LongFunction<String> build) {
    Linked current = linked;
    return current == null ? -1 : current.outbound().send(build);
  }

  /** 지금까지 보내라고 한 것을 소켓에 넘길 때까지 최대 timeoutMs 기다립니다. */
  void awaitSent(long timeoutMs) {
    Linked current = linked;
    if (current != null) {
      await(current.outbound().drained(), timeoutMs);
    }
  }

  void start() {
    post(
        () -> {
          if (!running) {
            running = true;
            connect();
          }
        });
  }

  /** 1000으로 닫고 다시 붙지 않습니다. 부른 스레드가 최대 timeoutMs 기다립니다. */
  void stop(long timeoutMs) {
    CompletableFuture<Void> done = new CompletableFuture<>();
    CompletableFuture<Transport> leftOver = new CompletableFuture<>();
    boolean posted =
        post(
            () -> {
              running = false;
              generation++;
              clearTimer();
              stopLiveness();
              Transport socket = transport;
              Outbound queue = outbound;
              boolean wasConnected = linked != null;
              transport = null;
              outbound = null;
              linked = null;
              rejected = false;
              if (wasConnected) {
                Log.guard(handlers::disconnected);
              }
              if (socket == null) {
                done.complete(null);
                return;
              }
              leftOver.complete(socket);
              // 보내던 것을 마저 넘긴 뒤 닫습니다.
              queue
                  .drained()
                  .thenCompose(ignored -> socket.close(CLOSE_NORMAL))
                  .whenComplete((ignored, error) -> done.complete(null));
            });
    if (posted && !await(done, timeoutMs)) {
      Transport socket = leftOver.getNow(null);
      if (socket != null) {
        Log.guard(socket::abort);
      }
    }
  }

  private static boolean await(CompletableFuture<?> future, long timeoutMs) {
    try {
      future.get(timeoutMs, TimeUnit.MILLISECONDS);
      return true;
    } catch (InterruptedException interrupted) {
      Thread.currentThread().interrupt();
      return false;
    } catch (ExecutionException | TimeoutException failed) {
      return false;
    }
  }

  private boolean post(Runnable action) {
    try {
      executor.execute(() -> Log.guard(action));
      return true;
    } catch (RejectedExecutionException stopped) {
      return false;
    }
  }

  private void postFor(long id, Runnable action) {
    post(
        () -> {
          if (id == generation) {
            action.run();
          }
        });
  }

  private void connect() {
    Log.debug(() -> "connecting to " + config.label());
    long id = ++generation;
    rejected = false;
    Transport.Listener listener =
        new Transport.Listener() {
          @Override
          public void text(String message) {
            postFor(id, () -> onMessage(message));
          }

          @Override
          public void closed(int code, String reason) {
            String detail =
                reason == null || reason.isEmpty() ? "code " + code : "code " + code + ", " + reason;
            // 서버가 닫는 중이면 JDK가 답하고 닫으므로 여기서 끊지 않습니다.
            postFor(id, () -> end(detail, false));
          }

          @Override
          public void failed(Throwable error) {
            postFor(id, () -> end(describe(error), true));
          }
        };
    setTimer(OPEN_TIMEOUT_MS, () -> end("not open within " + OPEN_TIMEOUT_MS + "ms", true));
    CompletableFuture<Transport> opening;
    try {
      opening = transports.connect(config.serverUrl(), listener);
    } catch (Throwable error) {
      end("cannot create WebSocket: " + describe(error), true);
      return;
    }
    opening.whenComplete(
        (socket, error) -> {
          boolean posted =
              post(
                  () -> {
                    if (id != generation) {
                      if (socket != null) {
                        socket.abort();
                      }
                    } else if (error != null) {
                      end(describe(error), true);
                    } else {
                      onOpen(id, socket);
                    }
                  });
          if (!posted && socket != null) {
            socket.abort();
          }
        });
  }

  private void onOpen(long id, Transport socket) {
    transport = socket;
    outbound =
        new Outbound(
            socket,
            nextSeq,
            error -> postFor(id, () -> end("send failed: " + describe(error), true)));
    // 토큰은 kubelet이 갈아 끼우므로 소켓이 열릴 때마다 읽습니다. 못 읽어도 토큰 없이 보내면 서버가 이유를 알립니다.
    String token = null;
    try {
      token = identity.token().get();
    } catch (Throwable error) {
      Log.debug(() -> "token read failed: " + Log.describe(error));
    }
    String value = token;
    long seq =
        outbound.send(
            number ->
                Messages.hello(
                    number,
                    System.currentTimeMillis(),
                    identity.sdkVersion(),
                    identity.namespace(),
                    identity.podName(),
                    identity.instanceId(),
                    identity.app(),
                    identity.capabilities(),
                    value));
    // 토큰 값은 로그에 쓰지 않습니다.
    Log.debug(
        () ->
            "hello sent seq=" + seq + " pod=" + identity.namespace() + "/" + identity.podName()
                + " instance=" + identity.instanceId() + " token=" + (value == null ? "no" : "yes"));
    setTimer(WELCOME_TIMEOUT_MS, () -> end("no welcome within " + WELCOME_TIMEOUT_MS + "ms", true));
  }

  private void onMessage(String text) {
    // 어떤 메시지든 오면 연결이 살아 있는 것입니다.
    if (liveness != null) {
      liveness.received();
    }
    ServerMessage message;
    try {
      message = ServerMessage.parse(text);
    } catch (IllegalArgumentException invalid) {
      Log.debug(() -> "message ignored: " + invalid.getMessage());
      return;
    }
    if (linked == null && !rejected) {
      if (message instanceof ServerMessage.Welcome welcome) {
        onWelcome(welcome);
        return;
      }
      if (message instanceof ServerMessage.Reject reject) {
        onReject(reject.reason());
        return;
      }
    }
    if (message instanceof ServerMessage.Heartbeat) {
      Log.debug(() -> "heartbeat received");
      return;
    }
    // 서버는 welcome 뒤에만 request를 보냅니다.
    if (message instanceof ServerMessage.Request request && linked != null) {
      Log.debug(() -> "request received id=" + request.id() + " action=" + request.action());
      Log.guard(() -> handlers.request(request));
      return;
    }
    Log.debug(() -> "message ignored: out of order");
  }

  private void onWelcome(ServerMessage.Welcome welcome) {
    clearTimer();
    linked = new Linked(outbound, welcome);
    failures = 0;
    Log.debug(() -> "welcome " + welcome);
    // heartbeat를 보내지 않는 서버(heartbeatIntervalMs 없음)에는 이 판단을 하지 않습니다.
    if (welcome.heartbeatIntervalMs() != null) {
      startLiveness(LivenessWatch.timeoutFor(welcome.heartbeatIntervalMs()));
    }
    // 처음 연결은 조용히 넘어가고, 장애를 알린 뒤의 복구만 알립니다.
    if (outageReported) {
      Log.warn("connected to " + config.label());
    }
    outageReported = false;
    reportedRejects.clear();
    Log.guard(() -> handlers.connected(welcome));
  }

  private void onReject(String reason) {
    rejected = true;
    if (reportedRejects.size() < 20 && reportedRejects.add(reason)) {
      Log.warn("rejected by server: reason=" + Reports.truncate(reason, 100) + "; retrying");
    }
    // reject 경고가 이번 장애의 경고를 대신합니다. 서버가 닫지 않아도 welcome 제한 시간이 지나면 끊습니다.
    outageReported = true;
  }

  // 지금 소켓을 끝내고, 실행 중이면 재연결을 예약합니다.
  private void end(String detail, boolean abort) {
    Transport socket = transport;
    boolean wasConnected = linked != null;
    boolean wasRejected = rejected;
    generation++;
    if (outbound != null) {
      outbound.close();
    }
    transport = null;
    outbound = null;
    linked = null;
    rejected = false;
    clearTimer();
    stopLiveness();
    if (abort && socket != null) {
      Log.guard(socket::abort);
    }
    if (wasConnected) {
      Log.guard(handlers::disconnected);
    }
    if (!running) {
      return;
    }
    if (!outageReported) {
      outageReported = true;
      Log.warn(
          wasConnected
              ? "connection lost (" + detail + "); reconnecting"
              : "cannot connect to " + config.label() + " (" + detail
                  + "); retrying in the background");
    }
    failures = Math.min(failures + 1, 1_000_000);
    long delay = Backoff.reconnectDelay(failures, () -> ThreadLocalRandom.current().nextDouble());
    String what = wasConnected ? "disconnected" : wasRejected ? "rejected" : "connect failed";
    int attempt = failures;
    Log.debug(() -> what + " (" + detail + "); retry " + attempt + " in " + delay + "ms");
    setTimer(delay, this::connect);
  }

  private void startLiveness(long timeoutMs) {
    stopLiveness();
    LivenessWatch watch = new LivenessWatch(timeoutMs, steadyMs);
    liveness = watch;
    livenessTimer =
        executor.scheduleWithFixedDelay(
            () ->
                Log.guard(
                    () -> {
                      if (liveness != watch) {
                        return;
                      }
                      LivenessWatch.Result result = watch.check();
                      if (result == LivenessWatch.Result.SKIPPED) {
                        Log.debug(() -> "heartbeat check skipped (the JVM was paused)");
                      } else if (result == LivenessWatch.Result.DEAD) {
                        end("no message from server within " + timeoutMs + "ms", true);
                      }
                    }),
            LivenessWatch.CHECK_MS,
            LivenessWatch.CHECK_MS,
            TimeUnit.MILLISECONDS);
  }

  private void stopLiveness() {
    liveness = null;
    if (livenessTimer != null) {
      livenessTimer.cancel(false);
      livenessTimer = null;
    }
  }

  private void setTimer(long delayMs, Runnable action) {
    clearTimer();
    timer = executor.schedule(() -> Log.guard(action), delayMs, TimeUnit.MILLISECONDS);
  }

  private void clearTimer() {
    if (timer != null) {
      timer.cancel(false);
      timer = null;
    }
  }

  static String describe(Throwable error) {
    Throwable cause = error;
    while ((cause instanceof CompletionException || cause instanceof ExecutionException)
        && cause.getCause() != null) {
      cause = cause.getCause();
    }
    if (cause instanceof WebSocketHandshakeException handshake) {
      return "handshake failed with HTTP " + handshake.getResponse().statusCode();
    }
    if (cause instanceof ConnectException && cause.getMessage() == null) {
      return "connection refused";
    }
    return Log.describe(cause);
  }
}
