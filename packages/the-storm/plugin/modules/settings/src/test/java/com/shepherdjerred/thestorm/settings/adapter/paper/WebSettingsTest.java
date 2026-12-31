package com.shepherdjerred.thestorm.settings.adapter.paper;

import static java.nio.charset.StandardCharsets.UTF_8;
import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.settings.adapter.http.AccountEndpoint;
import com.shepherdjerred.thestorm.settings.adapter.http.AccountHttp;
import com.shepherdjerred.thestorm.settings.adapter.paper.SignInCodes.Given;
import com.shepherdjerred.thestorm.settings.adapter.paper.SignInCodes.Unavailable;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** The real command path against a small copy of the account service. */
final class WebSettingsTest {

  private static final UUID BEDROCK = new UUID(0L, 0x0009_0000_0000_0001L);
  private static final UUID JAVA = UUID.fromString("11111111-1111-4111-8111-111111111111");
  private static final String ASKED = "POST /internal/v1/codes";
  private static final String CANCELLED = "DELETE /internal/v1/codes";

  @TempDir private Path directory;

  private final List<String> requests = new CopyOnWriteArrayList<>();
  private final CountDownLatch finished = new CountDownLatch(1);
  private final ExecutorService workers = Executors.newVirtualThreadPerTaskExecutor();
  private volatile boolean stalled;
  private volatile boolean on = true;
  private final MainThread main = new MainThread();
  private Instant now = Instant.EPOCH;
  private SettingsFixture fixture;
  private StormDatabase database;
  private HttpServer service;
  private AccountEndpoint endpoint;
  private WebSettings settings;

  @BeforeEach
  void start() throws IOException {
    service = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    service.setExecutor(workers);
    service.createContext("/", this::answer);
    service.start();
    endpoint =
        new AccountEndpoint(
            URI.create("https://account.example.com"),
            URI.create("http://127.0.0.1:" + service.getAddress().getPort()),
            new byte[32],
            "synthetic");
    fixture = new SettingsFixture();
    database = StormDatabase.open(directory.resolve("unused.db"));
    var services = new Services();
    services.provide(GameMetrics.class, new GameMetrics());
    services.provide(SettingsRegistry.class, fixture.registry);
    services.provide(
        ManagedGameplay.class,
        new ManagedGameplay(
            (key, actor) ->
                CompletableFuture.completedFuture(ManagedGameplay.WEB_SETTINGS.equals(key) && on),
            () -> {},
            true,
            () -> now));
    settings =
        new WebSettings(
            new ModuleContext(
                fixture.plugin,
                fixture.plugin.getLifecycleManager(),
                main,
                new DirectComputePool(),
                database,
                services,
                directory,
                () -> now,
                RandomGenerator.getDefault(),
                fixture.plugin.getComponentLogger(),
                ProductAnalytics.disabled()),
            endpoint);
  }

  @AfterEach
  void stop() {
    settings.close();
    finished.countDown();
    service.stop(0);
    workers.close();
    fixture.close();
    database.close();
  }

  @Test
  void aBedrockPlayerGetsACodeAndAJavaPlayerGetsALink() throws InterruptedException {
    var bedrock = join("BedrockPlayer", BEDROCK);
    settings.sendLink(bedrock);
    assertThat(nextMessage(bedrock)).contains("Anyone you tell this code");
    assertThat(nextMessage(bedrock))
        .contains("account.example.com/code", "H7K-3QX-9WM")
        .doesNotContain("?t=");

    var java = join("JavaPlayer", JAVA);
    settings.sendLink(java);
    assertThat(nextMessage(java)).contains("This private link").doesNotContain("code");
    assertThat(requests).containsOnlyOnce(ASKED).doesNotContain(CANCELLED);
  }

  @Test
  void switchingTheFlagOffCancelsEveryCode() throws InterruptedException {
    main.tick();
    var bedrock = join("BedrockPlayer", BEDROCK);
    settings.sendLink(bedrock);
    assertThat(nextMessage(bedrock)).contains("Anyone you tell this code");
    assertThat(requests).doesNotContain(CANCELLED);

    on = false;
    now = now.plusSeconds(60);
    main.tick();
    main.runUntil(() -> requests.contains(CANCELLED));
  }

  @Test
  void aReplyThatStallsHoldsUpNeitherOtherPlayersNorTheCancellation() throws InterruptedException {
    try (var http = new AccountHttp(endpoint, Duration.ofMillis(300))) {
      var codes =
          new SignInCodes(
              new SignInCodes.Service(http::code, http::dropCodes),
              () -> now,
              main.mainThread(),
              fixture.plugin.getComponentLogger());
      stalled = true;
      assertThat(answered(codes.ask(BEDROCK, "made-up-link"))).isEqualTo(new Unavailable());
      stalled = false;
      assertThat(answered(codes.ask(JAVA, "made-up-link"))).isInstanceOf(Given.class);

      stalled = true;
      var stuck = codes.ask(new UUID(0L, 3L), "made-up-link");
      codes.switched(false);
      assertThat(requests).doesNotContain(CANCELLED);
      assertThat(answered(stuck)).isEqualTo(new Unavailable());
      main.runUntil(() -> requests.contains(CANCELLED));

      // That cancellation stalls too, so a later check has to send another.
      stalled = false;
      main.runUntil(() -> {
        codes.switched(false);
        return requests.stream().filter(CANCELLED::equals).count() == 2;
      });
    }
  }

  private SignInCodes.Answer answered(CompletableFuture<SignInCodes.Answer> asked)
      throws InterruptedException {
    main.runUntil(asked::isDone);
    return asked.join();
  }

  private PlayerMock join(String name, UUID id) {
    var player =
        new PlayerMock(fixture.server, name, id) {
          @Override
          public String getClientBrandName() {
            return "vanilla";
          }
        };
    fixture.server.addPlayer(player);
    return player;
  }

  private String nextMessage(PlayerMock player) throws InterruptedException {
    var message = new AtomicReference<@Nullable Component>();
    main.runUntil(() -> {
      message.set(player.nextComponentMessage());
      return message.get() != null;
    });
    return PlainTextComponentSerializer.plainText().serialize(requireNonNull(message.get()));
  }

  private void answer(HttpExchange exchange) throws IOException {
    try (exchange) {
      exchange.getRequestBody().readAllBytes();
      var path = exchange.getRequestURI().getPath();
      if (path.endsWith("/changes")) {
        hold();
        return;
      }
      var stall = stalled;
      requests.add(exchange.getRequestMethod() + " " + path);
      if (stall) {
        exchange.sendResponseHeaders(200, 100);
        exchange.getResponseBody().write('{');
        exchange.getResponseBody().flush();
        hold();
      } else if ("POST".equals(exchange.getRequestMethod())) {
        var body = "{\"version\":1,\"code\":\"H7K-3QX-9WM\",\"expiresAt\":300}".getBytes(UTF_8);
        exchange.sendResponseHeaders(200, body.length);
        exchange.getResponseBody().write(body);
      } else {
        exchange.sendResponseHeaders(204, -1);
      }
    }
  }

  private void hold() {
    try {
      finished.await();
    } catch (InterruptedException interrupted) {
      Thread.currentThread().interrupt();
    }
  }

  /** The server's main thread, which the test runs by hand. */
  private static final class MainThread implements Scheduler {
    private final BlockingQueue<Runnable> tasks = new LinkedBlockingQueue<>();
    private final List<Runnable> repeating = new ArrayList<>();

    @Override
    public void runOnMainThread(Runnable task) {
      tasks.add(task);
    }

    @Override
    public Cancellable runOnMainThreadLater(Duration delay, Runnable task) {
      throw new AssertionError("Unexpected delayed task");
    }

    @Override
    public Cancellable repeatOnMainThread(Duration delay, Duration period, Runnable task) {
      repeating.add(task);
      return () -> repeating.remove(task);
    }

    @Override
    public Executor mainThread() {
      return tasks::add;
    }

    /** Every repeating check comes due once. */
    void tick() {
      tasks.addAll(repeating);
    }

    /** Runs what arrives until this is so. */
    void runUntil(BooleanSupplier done) throws InterruptedException {
      while (!done.getAsBoolean()) {
        var task = tasks.poll(10, TimeUnit.SECONDS);
        assertThat(task).as("something for the main thread to do").isNotNull();
        requireNonNull(task).run();
      }
    }
  }
}
