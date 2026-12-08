package io.github.gwangholee507.glasspod;

import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.stream.Collectors;

/**
 * Glasspod Java SDK입니다. 앱 안에서 Glasspod 서버에 WebSocket으로 붙습니다(design.md 5.1, 8장).
 * 연결된 동안 주기마다 metrics를 보내고, 일이 생기자마자 event를 보내며, snapshot 요청에 답합니다.
 * SDK 상태는 프로세스에 하나입니다. 어느 메서드도 앱으로 예외를 던지지 않습니다.
 * Spring Boot 앱은 glasspod-spring-boot-starter를 넣으면 start()와 stop()을 부를 필요가 없습니다.
 */
public final class Glasspod {
  static final String SDK_VERSION = "0.0.0";
  // 서버가 이보다 짧은 주기를 주면 이 값을 씁니다.
  static final long MIN_METRICS_INTERVAL_MS = 1000;
  private static final long MAX_METRICS_INTERVAL_MS = Integer.MAX_VALUE;
  private static final long STOP_TIMEOUT_MS = 1000;
  private static final long CRASH_SEND_TIMEOUT_MS = 500;

  // start() 전에도, SDK가 꺼져 있어도 지표를 등록하고 상태를 정하고 요청을 셀 수 있습니다.
  private static final Registry REGISTRY = new Registry();
  private static final Log.Once WARNINGS = new Log.Once();
  private static final StateStore STATES = new StateStore(WARNINGS);
  private static final HttpRequests HTTP = new HttpRequests();
  // 모든 메시지의 seq입니다. 재연결하거나 다시 시작해도 이어집니다(design.md 7.2).
  private static final AtomicLong SEQ = new AtomicLong();
  private static final EventAggregator EVENTS =
      new EventAggregator(
          Glasspod::sendEvent,
          Glasspod::link,
          () -> System.nanoTime() / 1_000_000,
          System::currentTimeMillis);

  // 프로세스에서 처음 start()할 때 만들고, 다시 시작해도 그대로 씁니다(design.md 7.3).
  private static String instanceId;
  private static volatile Session session;

  private Glasspod() {}

  /** 서버 주소와 Pod 정보는 환경변수(GLASSPOD_SERVER, POD_NAME, POD_NAMESPACE, GLASSPOD_TOKEN_FILE)에서 읽습니다. */
  public static void start() {
    start(null);
  }

  /** app은 hello에 싣는 앱 이름과 버전입니다. 없으면 null입니다. */
  public static void start(AppInfo app) {
    start(app, System::getenv);
  }

  /**
   * env는 위의 이름으로 설정 값을 찾는 함수입니다. 프레임워크 통합이 자기 설정을 거쳐 읽을 때 씁니다.
   * 설정에 문제가 있으면 경고 한 줄을 남기고 아무것도 하지 않습니다.
   */
  public static synchronized void start(AppInfo app, Function<String, String> env) {
    try {
      if (session != null) {
        Log.debug(() -> "start ignored: already started");
        return;
      }
      Config.Result result = Config.read(env);
      if (result.config() == null) {
        Log.warn("disabled: " + result.problems().stream().collect(Collectors.joining(", ")));
        return;
      }
      if (instanceId == null) {
        instanceId = UUID.randomUUID().toString();
      }
      Session created = new Session(result.config(), checkApp(app));
      // 먼저 두어야 welcome을 받았을 때 보관분이 나갑니다.
      session = created;
      created.start();
    } catch (Throwable error) {
      Log.warn("disabled: start failed (" + Log.describe(error) + ")");
      Log.guard(Glasspod::stop);
    }
  }

  /** 1000으로 연결을 닫고 다시 붙지 않습니다. 최대 1초 기다립니다. 다시 start()할 수 있습니다. */
  public static synchronized void stop() {
    Session current = session;
    if (current == null) {
      return;
    }
    // 이 뒤의 event는 버립니다.
    session = null;
    Log.guard(EVENTS::reset);
    Log.guard(current::stop);
  }

  /** 지금 값을 보내는 app.* 지표를 등록합니다. 보낼 때마다 SDK 스레드에서 read를 부르므로 가벼운 콜백을 씁니다. */
  public static void gauge(String name, Supplier<? extends Number> read) {
    Log.guard(() -> REGISTRY.gauge(name, read));
  }

  /** 누적값을 보내는 app.* 지표를 만듭니다. 같은 이름이면 같은 counter를 돌려줍니다. */
  public static Counter counter(String name) {
    try {
      return REGISTRY.counter(name);
    } catch (Throwable error) {
      Log.debug(() -> "counter failed: " + Log.describe(error));
      return amount -> {};
    }
  }

  /** 앱이 잡은 예외를 보고합니다. 같은 예외가 쏟아지면 묶어서 보냅니다. */
  public static void exception(Throwable error) {
    exception(error, null);
  }

  /** data는 함께 보낼 값입니다(예: Map.of("job", "payment-sync")). errorType과 stack은 SDK가 채웁니다. */
  public static void exception(Throwable error, Map<String, ?> data) {
    Log.guard(
        () -> {
          if (error == null) {
            WARNINGS.warn("exception:null", "exception ignored: the error is null");
            return;
          }
          EVENTS.record(Reports.exception(error, data, null, WARNINGS));
        });
  }

  /** 상태 값을 정합니다(이름은 app.*). 값이 바뀔 때만 state 이벤트를 보냅니다. */
  public static void state(String name, String value) {
    Log.guard(
        () -> {
          // 두 스레드가 함께 바꿔도 바뀐 순서대로 보냅니다.
          synchronized (STATES) {
            EventContent content = STATES.set(name, value);
            if (content != null) {
              EVENTS.record(content);
            }
          }
        });
  }

  /** 개발자가 정의한 info 이벤트를 보냅니다(이름은 app.*). */
  public static void event(String name) {
    event(name, EventLevel.INFO, null, null);
  }

  /** level이 null이면 info입니다. message와 data는 null이어도 됩니다. */
  public static void event(String name, EventLevel level, String message, Map<String, ?> data) {
    Log.guard(
        () -> {
          EventContent content = Reports.custom(name, level, message, data, WARNINGS);
          if (content != null) {
            EVENTS.record(content);
          }
        });
  }

  /** 서버 통합이 HTTP 요청을 셀 때 씁니다. 한 번이라도 부르면 http.* 지표를 보냅니다. */
  public static HttpRequests httpRequests() {
    HTTP.use();
    return HTTP;
  }

  // hello 스키마에 맞지 않는 app은 보내지 않습니다. 보내면 서버가 hello를 거절합니다(invalid-hello).
  private static AppInfo checkApp(AppInfo app) {
    if (app == null) {
      return null;
    }
    if (app.name() == null || app.name().isEmpty()) {
      Log.warn("app is not sent: app.name must be a non-empty string");
      return null;
    }
    boolean noVersion = app.version() == null || app.version().isEmpty();
    return noVersion ? new AppInfo(app.name(), null) : app;
  }

  private static long link() {
    Session current = session;
    if (current == null) {
      return EventAggregator.OFF;
    }
    ServerMessage.Welcome welcome = current.connection.welcome();
    return welcome == null ? EventAggregator.OFFLINE : welcome.maxEventsPerMinute();
  }

  private static long sendEvent(EventContent content, long ts, long count) {
    Session current = session;
    return current == null
        ? -1
        : current.connection.send(seq -> Messages.event(seq, ts, content, count));
  }

  /** start()부터 stop()까지의 것입니다. */
  private static final class Session implements Connection.Handlers {
    final Connection connection;
    private final ScheduledThreadPoolExecutor executor;
    private final RuntimeSampler runtime = new RuntimeSampler();
    private CrashHandler crashes;
    // SDK 스레드에서만 씁니다.
    private ScheduledFuture<?> metrics;

    Session(Config config, AppInfo app) {
      executor =
          new ScheduledThreadPoolExecutor(
              1,
              task -> {
                Thread thread = new Thread(task, "glasspod");
                // SDK 스레드가 앱 종료를 막지 않게 합니다.
                thread.setDaemon(true);
                return thread;
              });
      executor.setRemoveOnCancelPolicy(true);
      Supplier<String> token =
          config.tokenFile() == null ? () -> null : new TokenReader(config.tokenFile())::read;
      Connection.Identity identity =
          new Connection.Identity(
              SDK_VERSION,
              config.namespace(),
              config.podName(),
              instanceId,
              app,
              Snapshot.SUPPORTED_ACTIONS,
              token);
      connection =
          new Connection(
              config,
              identity,
              SEQ::getAndIncrement,
              JdkTransport.factory(Duration.ofMillis(Connection.OPEN_TIMEOUT_MS)),
              executor,
              () -> System.nanoTime() / 1_000_000,
              this);
    }

    void start() {
      crashes = CrashHandler.install(this::crashed);
      executor.scheduleWithFixedDelay(
          () -> Log.guard(EVENTS::check),
          EventAggregator.CHECK_INTERVAL_MS,
          EventAggregator.CHECK_INTERVAL_MS,
          TimeUnit.MILLISECONDS);
      connection.start();
    }

    void stop() {
      if (crashes != null) {
        crashes.uninstall();
      }
      connection.stop(STOP_TIMEOUT_MS);
      executor.shutdownNow();
    }

    // 한 스레드가 처리되지 않은 예외로 끝납니다. Java에서는 프로세스가 함께 끝나는지 알 수 없어 보통 이벤트처럼 보내고,
    // 바로 끝나는 경우를 위해 소켓에 넘길 때까지 잠깐 기다립니다.
    private void crashed(Thread thread, Throwable error) {
      Map<String, Object> extra = new LinkedHashMap<>();
      extra.put("origin", "uncaughtException");
      extra.put("thread", Reports.truncate(thread.getName(), 100));
      EVENTS.record(Reports.exception(error, null, extra, WARNINGS));
      connection.awaitSent(CRASH_SEND_TIMEOUT_MS);
    }

    @Override
    public void connected(ServerMessage.Welcome welcome) {
      // 보관한 event를 먼저 보내고(일어난 순서), 그 뒤에 metrics를 보냅니다.
      Log.guard(EVENTS::connected);
      disconnected();
      long interval =
          Math.min(
              Math.max(welcome.metricsIntervalMs(), MIN_METRICS_INTERVAL_MS),
              MAX_METRICS_INTERVAL_MS);
      Log.debug(() -> "metrics every " + interval + "ms");
      metrics =
          executor.scheduleWithFixedDelay(
              () -> Log.guard(this::sendMetrics), 0, interval, TimeUnit.MILLISECONDS);
    }

    @Override
    public void disconnected() {
      if (metrics != null) {
        metrics.cancel(false);
        metrics = null;
      }
    }

    @Override
    public void request(ServerMessage.Request request) {
      Messages.Answer answer =
          Snapshot.answer(request.action(), () -> Snapshot.current(STATES, HTTP));
      long seq =
          connection.send(
              number ->
                  Messages.response(number, System.currentTimeMillis(), request.id(), answer));
      Log.debug(() -> "response sent seq=" + seq + " replyTo=" + request.id() + " ok=" + answer.ok());
    }

    // 값은 runtime.*, http.*, app.* 순서로 보냅니다. 보낼 값이 없어도 보내며, 이것이 heartbeat입니다.
    private void sendMetrics() {
      if (connection.welcome() == null) {
        return;
      }
      List<Messages.Metric> values = new ArrayList<>(runtime.collect());
      values.addAll(HTTP.collect());
      values.addAll(REGISTRY.collect());
      long seq =
          connection.send(
              number -> Messages.metrics(number, System.currentTimeMillis(), values));
      Log.debug(() -> "metrics sent seq=" + seq + " values=" + values.size());
    }
  }
}
