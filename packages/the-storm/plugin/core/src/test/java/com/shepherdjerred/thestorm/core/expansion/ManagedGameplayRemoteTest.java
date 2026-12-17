package com.shepherdjerred.thestorm.core.expansion;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

final class ManagedGameplayRemoteTest {
  private static final UUID ACTOR = new UUID(1, 1);

  private static void withProvider(int status, String body, Consumer<ManagedGameplay> verify)
      throws IOException {
    var server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext(
        "/v1/evaluate",
        exchange -> {
          var bytes = body.getBytes(UTF_8);
          exchange.sendResponseHeaders(status, bytes.length);
          try (var stream = exchange.getResponseBody()) {
            stream.write(bytes);
          }
        });
    server.start();
    try (var flags =
        ManagedGameplay.remote(
            "http://127.0.0.1:" + server.getAddress().getPort(), "minecraft/tsmc")) {
      verify.accept(flags);
    } finally {
      server.stop(0);
    }
  }

  @ParameterizedTest
  @ValueSource(ints = {429, 503})
  void retryableHttpFailuresUseTheDeclaredOffDefault(int status) throws IOException {
    withProvider(
        status,
        "temporarily unavailable",
        flags -> {
          var observed = new AtomicBoolean();
          assertThat(
                  flags
                      .enabledOrDefault(
                          ManagedGameplay.BEGINNERS_LUCK,
                          ACTOR,
                          false,
                          failure -> observed.set(true))
                      .join())
              .isFalse();
          assertThat(observed.get()).isTrue();
          assertThat(flags.cachedEnabled(ManagedGameplay.BEGINNERS_LUCK, ACTOR)).contains(false);
        });
  }

  @ParameterizedTest
  @ValueSource(ints = {400, 401, 403, 404})
  void missingFlagsAndInvalidRequestsFailLoudly(int status) throws IOException {
    withProvider(
        status,
        "broken flag contract",
        flags -> {
          assertThatThrownBy(() ->
                  flags
                      .enabledOrDefault(ManagedGameplay.BEGINNERS_LUCK, ACTOR, false, failure -> {})
                      .join())
              .hasRootCauseMessage("Flags evaluation returned HTTP %s", status);
          assertThat(flags.cachedEnabled(ManagedGameplay.BEGINNERS_LUCK, ACTOR)).isEmpty();
        });
  }

  @ParameterizedTest
  @ValueSource(strings = {"invalid json", "{\"enabled\":\"false\"}", "{}"})
  void malformedSuccessfulAnswersNeverBecomeFalse(String body) throws IOException {
    withProvider(
        200,
        body,
        flags -> {
          var observed = new AtomicBoolean();
          assertThatThrownBy(() ->
                  flags
                      .enabledOrDefault(
                          ManagedGameplay.BEGINNERS_LUCK,
                          ACTOR,
                          false,
                          failure -> observed.set(true))
                      .join())
              .isInstanceOf(java.util.concurrent.CompletionException.class);
          assertThat(observed.get()).isFalse();
          assertThat(flags.cachedEnabled(ManagedGameplay.BEGINNERS_LUCK, ACTOR)).isEmpty();
        });
  }

  @Test
  void explicitFalseIsPreservedOverATrueDefault() throws IOException {
    withProvider(
        200,
        "{\"enabled\":false}",
        flags ->
            assertThat(
                    flags
                        .enabledOrDefault(
                            ManagedGameplay.BEGINNERS_LUCK,
                            ACTOR,
                            true,
                            failure -> {
                              throw new AssertionError("False is not unavailable");
                            })
                        .join())
                .isFalse());
  }

  @Test
  void aConnectionOutageUsesTheDeclaredOffDefault() throws IOException {
    var server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    var port = server.getAddress().getPort();
    server.start();
    server.stop(0);
    try (var flags = ManagedGameplay.remote("http://127.0.0.1:" + port, "minecraft/tsmc")) {
      assertThat(flags.ipEnforcementDefault()).isFalse();
      assertThat(
              flags
                  .enabledOrDefault(ManagedGameplay.BEGINNERS_LUCK, ACTOR, false, failure -> {})
                  .join())
          .isFalse();
      assertThat(flags.cachedEnabled(ManagedGameplay.BEGINNERS_LUCK, ACTOR)).contains(false);
      assertThat(flags.enabled(ManagedGameplay.ASYNC_CHAT_MODERATION, ACTOR).join()).isTrue();
      assertThat(flags.enabled(ManagedGameplay.STAFF, ACTOR).join()).isTrue();
    }
    try (var betaFlags = ManagedGameplay.remote("http://127.0.0.1:" + port, "minecraft/sandbox")) {
      assertThat(betaFlags.ipEnforcementDefault()).isTrue();
      assertThat(betaFlags.enabled(ManagedGameplay.ASYNC_CHAT_MODERATION, ACTOR).join()).isTrue();
      assertThatThrownBy(() -> betaFlags.enabled(ManagedGameplay.STAFF, ACTOR).join())
          .hasCauseInstanceOf(FlagProviderUnavailableException.class);
    }
  }

  @Test
  void productionContentSafetyKeepsItsLastAnswerThroughAProviderOutage() throws IOException {
    var status = new java.util.concurrent.atomic.AtomicInteger(200);
    var body = new java.util.concurrent.atomic.AtomicReference<>("{\"enabled\":false}");
    var requests = new java.util.concurrent.atomic.AtomicInteger();
    var server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext(
        "/v1/evaluate",
        exchange -> {
          requests.incrementAndGet();
          var bytes = body.get().getBytes(UTF_8);
          exchange.sendResponseHeaders(status.get(), bytes.length);
          try (var stream = exchange.getResponseBody()) {
            stream.write(bytes);
          }
        });
    server.start();
    var metrics = new com.shepherdjerred.thestorm.core.metrics.GameMetrics();
    var other = new UUID(2, 2);
    try (var flags =
        ManagedGameplay.remote(
            "http://127.0.0.1:" + server.getAddress().getPort(), "minecraft/tsmc", metrics)) {
      var unavailable = new AtomicBoolean();
      assertThat(
              flags
                  .enabledOrDefault(
                      ManagedGameplay.CONTENT_SAFETY,
                      ACTOR,
                      false,
                      failure -> unavailable.set(true))
                  .join())
          .isFalse();

      status.set(503);
      body.set("temporarily unavailable");
      requests.set(0);
      assertThat(
              flags
                  .enabledOrDefault(
                      ManagedGameplay.CONTENT_SAFETY,
                      ACTOR,
                      false,
                      failure -> unavailable.set(true))
                  .join())
          .as("the last successful answer survives the outage")
          .isFalse();
      assertThat(
              flags
                  .enabledOrDefault(
                      ManagedGameplay.CONTENT_SAFETY,
                      other,
                      false,
                      failure -> unavailable.set(true))
                  .join())
          .as("an actor never read before gets the declared production default")
          .isTrue();
      assertThat(unavailable.get()).isFalse();
      assertThat(requests.get()).as("each evaluation retries once").isEqualTo(4);
      assertThat(
              com.shepherdjerred.thestorm.core.flags.FlagsClient.failures(metrics)
                  .values()
                  .get(java.util.List.of("http_5xx", "retry")))
          .isEqualTo(2L);
    } finally {
      server.stop(0);
    }
  }

  @Test
  void productionKeepsGameAnnouncementsOnThroughAProviderOutage() throws IOException {
    withProvider(
        503,
        "temporarily unavailable",
        flags ->
            assertThat(flags.enabled(ManagedGameplay.GAME_ANNOUNCEMENTS, ACTOR).join()).isTrue());
  }
}
