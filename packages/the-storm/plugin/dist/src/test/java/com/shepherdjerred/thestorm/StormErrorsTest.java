package com.shepherdjerred.thestorm;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.expansion.FlagProviderUnavailableException;
import io.sentry.SentryEvent;
import io.sentry.SentryExceptionFactory;
import io.sentry.SentryOptions;
import io.sentry.SentryStackTraceFactory;
import io.sentry.protocol.Request;
import io.sentry.protocol.SentryException;
import io.sentry.protocol.User;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.apache.logging.log4j.Level;
import org.apache.logging.log4j.core.LogEvent;
import org.apache.logging.log4j.core.LoggerContext;
import org.apache.logging.log4j.core.impl.Log4jLogEvent;
import org.apache.logging.log4j.message.ParameterizedMessage;
import org.apache.logging.log4j.message.SimpleMessage;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class StormErrorsTest {
  @Test
  void keepsWhatExplainsAFailureAndRemovesCredentials() {
    var event = new SentryEvent();
    var exception = new SentryException();
    exception.setValue("Alice could not join: password=hunter2");
    event.setExceptions(List.of(exception));
    var user = new User();
    user.setId("42");
    user.setEmail("alice@example.test");
    event.setUser(user);
    event.setRequest(new Request());
    event.setExtras(Map.of("player", "Alice", "token", "abc"));
    event.setTag("module", "towns");
    event.setTag("api_key", "abc");

    StormErrors.sanitize(event);

    assertThat(exception.getValue()).isEqualTo("Alice could not join: password=[REDACTED]");
    var kept = java.util.Objects.requireNonNull(event.getUser());
    assertThat(kept.getId()).isEqualTo("42");
    assertThat(kept.getEmail()).isNull();
    assertThat(event.getRequest()).isNull();
    assertThat(event.getExtras()).isEqualTo(Map.of("player", "Alice", "token", "[REDACTED]"));
    assertThat(event.getTags()).isEqualTo(Map.of("module", "towns", "api_key", "[REDACTED]"));
  }

  @Test
  void anExceptionCarriesWhatWasLoggedWithIt() {
    var sent = new ArrayList<SentryEvent>();
    var appender = appender(sent);
    appender.append(
        log(
            "TheStorm",
            Level.ERROR,
            "Could not save plot p-1 with token=abc",
            failure("com.shepherdjerred.thestorm.towns.Guard")));

    assertThat(sent)
        .singleElement()
        .satisfies(event -> {
          StormErrors.sanitize(event);
          assertThat(java.util.Objects.requireNonNull(event.getMessage()).getFormatted())
              .isEqualTo("Could not save plot p-1 with token=[REDACTED]");
          assertThat(event.getTag("logger")).isEqualTo("TheStorm");
        });
  }

  @Test
  void reportsOurErrorsHoweverTheyWereLogged() {
    var sent = new ArrayList<SentryEvent>();
    var appender = appender(sent);
    var ours = failure("com.shepherdjerred.thestorm.towns.Guard");
    var external = failure("jdk.internal.net.http.HttpClientImpl");

    appender.append(log("Minecraft", Level.ERROR, "Could not pass event", ours));
    appender.append(log("Minecraft", Level.ERROR, "Could not pass event", ours));
    assertThat(sent).singleElement().extracting(SentryEvent::getThrowable).isSameAs(ours);
    sent.clear();

    appender.append(log("TheStorm", Level.ERROR, "Player Alice failed", external));
    assertThat(sent)
        .singleElement()
        .satisfies(event -> {
          assertThat(event.getThrowable()).isSameAs(external);
          assertThat(event.getFingerprints())
              .containsExactly("IllegalStateException", "TheStorm", "message");
        });
    sent.clear();

    appender.append(
        log("com.shepherdjerred.thestorm.core.Something", Level.ERROR, "No exception", null));
    assertThat(sent).hasSize(1);
    sent.clear();

    appender.append(log("Minecraft", Level.ERROR, "Another plugin's", failure("other.Plugin")));
    appender.append(log("Minecraft", Level.ERROR, "No exception", null));
    appender.append(log("TheStorm", Level.WARN, "Only a warning", failure("other.Plugin")));
    assertThat(sent).isEmpty();
  }

  @Test
  void reportsAFreezeOnceWithTheMainThreadsStack() {
    var sent = new ArrayList<SentryEvent>();
    var appender = appender(sent);

    appender.append(watchdog("The server has not responded for 10 seconds! Creating", 0));
    appender.append(watchdog("------------------------------", 1));
    appender.append(watchdog("\tcom.shepherdjerred.thestorm.towns.Guard.world", 1));
    appender.append(watchdog("The server has not responded for 15 seconds! Creating", 5_000));
    appender.append(watchdog("The server has not responded for 20 seconds! Creating", 10_000));
    assertThat(sent)
        .singleElement()
        .satisfies(event -> {
          var stall = java.util.Objects.requireNonNull(event.getThrowable());
          assertThat(stall).isInstanceOf(MainThreadStall.class);
          assertThat(stall.getStackTrace())
              .anyMatch(frame -> frame.getClassName().equals(StormErrorsTest.class.getName()));
        });

    appender.append(watchdog("The server has not responded for 10 seconds! Creating", 77_000));
    assertThat(sent).hasSize(2);
  }

  @Test
  void groupsByWhereOurCodeFailedAndKeepsTheMessages() {
    var viaBed =
        failure(
            "com.shepherdjerred.thestorm.towns.Guard",
            "com.shepherdjerred.thestorm.towns.Guard",
            "com.shepherdjerred.thestorm.towns.CombatListener",
            "net.minecraft.world.level.block.BedBlock");
    var viaAnchor =
        new java.util.concurrent.CompletionException(
            failure(
                "com.shepherdjerred.thestorm.towns.Guard",
                "com.shepherdjerred.thestorm.towns.Guard",
                "com.shepherdjerred.thestorm.towns.CombatListener",
                "net.minecraft.world.level.block.RespawnAnchorBlock"));
    var viaVehicle =
        failure(
            "com.shepherdjerred.thestorm.towns.Guard",
            "com.shepherdjerred.thestorm.towns.EntityListener");

    var bed = sanitized(viaBed);
    assertThat(bed.getFingerprints())
        .containsExactly("IllegalStateException", "Guard.run", "CombatListener.run");
    assertThat(sanitized(viaAnchor).getFingerprints()).isEqualTo(bed.getFingerprints());
    assertThat(sanitized(viaVehicle).getFingerprints()).isNotEqualTo(bed.getFingerprints());
    assertThat(bed.getTag("location")).isEqualTo("Guard.run, from CombatListener.run");
    assertThat(java.util.Objects.requireNonNull(sanitized(viaAnchor).getExceptions()))
        .extracting(SentryException::getValue)
        .containsExactly("private to Alice", "java.lang.IllegalStateException: private to Alice");
    var external = sanitized(failure("other.Plugin"));
    assertThat(external.getTag("location")).isNull();
    assertThat(java.util.Objects.requireNonNull(external.getExceptions()))
        .allSatisfy(exception -> assertThat(exception.getValue()).isEqualTo("private to Alice"));
  }

  @Test
  void namesAReleaseByTheJarsContent(@TempDir Path directory) throws IOException {
    var jar = Files.writeString(directory.resolve("a.jar"), "one");
    var same = Files.writeString(directory.resolve("b.jar"), "one");
    var other = Files.writeString(directory.resolve("c.jar"), "two");

    var release = StormErrors.contentRelease("0.1.0", jar);

    assertThat(release).matches("0\\.1\\.0\\+[0-9a-f]{12}");
    assertThat(StormErrors.contentRelease("0.1.0", same)).isEqualTo(release);
    assertThat(StormErrors.contentRelease("0.1.0", other)).isNotEqualTo(release);
  }

  private static StormErrors appender(List<SentryEvent> sent) {
    return new StormErrors(new LoggerContext("test"), Thread.currentThread(), sent::add);
  }

  /** Builds the exceptions as the SDK does before it hands an event to {@code beforeSend}. */
  private static SentryEvent sanitized(Throwable error) {
    var options = new SentryOptions();
    options.addInAppInclude("com.shepherdjerred.");
    var event = new SentryEvent(error);
    event.setExceptions(
        new SentryExceptionFactory(new SentryStackTraceFactory(options))
            .getSentryExceptions(error));
    return StormErrors.sanitize(event);
  }

  /** Thrown by the first class, called by each next one through a lambda. */
  private static IllegalStateException failure(String... classes) {
    var error = new IllegalStateException("private to Alice");
    error.setStackTrace(
        java.util.Arrays.stream(classes)
            .map(name -> new StackTraceElement(name, "lambda$run$3", "Source.java", 1))
            .toArray(StackTraceElement[]::new));
    return error;
  }

  private static LogEvent log(
      String logger, Level level, String message, @Nullable Throwable error) {
    return Log4jLogEvent.newBuilder()
        .setLoggerName(logger)
        .setLevel(level)
        .setMessage(new SimpleMessage(message))
        .setThrown(error)
        .build();
  }

  private static LogEvent watchdog(String message, long atMillis) {
    return Log4jLogEvent.newBuilder()
        .setLoggerName("Minecraft")
        .setThreadName("Paper Watchdog Thread")
        .setLevel(Level.ERROR)
        .setMessage(new SimpleMessage(message))
        .setTimeMillis(atMillis)
        .build();
  }

  @Test
  void defaultUncaughtHandlerDoesNotReenterItself() {
    // This must not recurse through ThreadGroup back to the installed default handler.
    StormErrors.printUncaught(Thread.currentThread(), new IllegalStateException("test"));
  }

  @Test
  void reportsUncaughtExternalFailuresAndForwardsTheOriginalToThePreviousHandler() {
    var error = new IllegalStateException("private");
    error.setStackTrace(
        new StackTraceElement[] {new StackTraceElement("other.Plugin", "run", "Plugin.java", 1)});
    var reported = new AtomicReference<Throwable>();
    var forwarded = new AtomicReference<Throwable>();
    StormErrors.forwardUncaught(
        Thread.currentThread(), error, (thread, failure) -> forwarded.set(failure), reported::set);
    assertThat(reported.get()).isSameAs(error);
    assertThat(forwarded.get()).isSameAs(error);
  }

  @Test
  void forwardsTheOriginalWhenReportingFails() {
    var error = new IllegalStateException("private");
    var forwarded = new AtomicReference<Throwable>();
    StormErrors.forwardUncaught(
        Thread.currentThread(),
        error,
        (thread, failure) -> forwarded.set(failure),
        failure -> {
          throw new IllegalStateException("reporter failed");
        });
    assertThat(forwarded.get()).isSameAs(error);
  }

  @Test
  void detectsOwnedFramesThroughWrappedExceptions() {
    var owned = new IllegalStateException("owned");
    owned.setStackTrace(
        new StackTraceElement[] {
          new StackTraceElement(
              "com.shepherdjerred.thestorm.SomeModule", "run", "SomeModule.java", 1)
        });
    assertThat(StormErrors.belongsToStorm(new RuntimeException(owned))).isTrue();
    var external = new IllegalStateException("external");
    external.setStackTrace(
        new StackTraceElement[] {new StackTraceElement("other.Plugin", "run", "Plugin.java", 1)});
    assertThat(StormErrors.belongsToStorm(external)).isFalse();
  }

  @Test
  void recognizesBridgeFailuresAndStopsAtCyclicCauses() {
    var bridge = new IllegalStateException("bridge");
    bridge.setStackTrace(
        new StackTraceElement[] {
          new StackTraceElement("com.shepherdjerred.mcbridge.Server", "run", "Server.java", 1)
        });
    assertThat(StormErrors.belongsToStorm(bridge)).isTrue();

    var first = new IllegalStateException("first");
    var second = new IllegalStateException("second");
    first.initCause(second);
    second.initCause(first);
    first.setStackTrace(new StackTraceElement[0]);
    second.setStackTrace(new StackTraceElement[0]);
    assertThat(StormErrors.belongsToStorm(first)).isFalse();
  }

  @Test
  void resolvesCanonicalErrorsDsnBeforeLegacyEnvVar() {
    assertThat(
            StormErrors.resolveDsn(key ->
                switch (key) {
                  case "ERRORS_DSN" -> "http://new@errors-ingest/20";
                  case "THESTORM_ERRORS_DSN" -> "http://old@errors-ingest/20";
                  default -> null;
                }))
        .isEqualTo("http://new@errors-ingest/20");
    assertThat(
            StormErrors.resolveDsn(
                key -> "THESTORM_ERRORS_DSN".equals(key) ? "http://old@errors-ingest/20" : null))
        .isEqualTo("http://old@errors-ingest/20");
    assertThat(StormErrors.resolveDsn(key -> null)).isNull();
  }

  @Test
  void configuresInAppIncludeAndRelease() {
    var options = new SentryOptions();
    StormErrors.configureOptions(options, "http://key@errors-ingest/20", "2026.12.22-abc1234");
    assertThat(options.getDsn()).isEqualTo("http://key@errors-ingest/20");
    assertThat(options.getRelease()).isEqualTo("2026.12.22-abc1234");
    assertThat(options.getInAppIncludes()).contains("com.shepherdjerred.");
    assertThat(options.getBeforeSend()).isNotNull();
  }

  @Test
  void fingerprintsFlagProviderUnavailableExceptionsIntoOneGroup() {
    var byType = new SentryEvent();
    var sentryEx = new SentryException();
    sentryEx.setType("FlagProviderUnavailableException");
    sentryEx.setValue("timeout talking to flags");
    byType.setExceptions(List.of(sentryEx));

    StormErrors.sanitize(byType);

    assertThat(byType.getFingerprints()).containsExactly("FlagProviderUnavailableException");
    assertThat(sentryEx.getValue()).isEqualTo("timeout talking to flags");

    var byThrowable =
        new SentryEvent(
            new RuntimeException(new FlagProviderUnavailableException(new IOException("down"))));
    StormErrors.sanitize(byThrowable);
    assertThat(byThrowable.getFingerprints()).containsExactly("FlagProviderUnavailableException");
  }

  @Test
  void keepsTheMessageAndGroupsByTemplateForErrorLogsWithoutExceptions() {
    var parameterized =
        Log4jLogEvent.newBuilder()
            .setLoggerName("com.shepherdjerred.thestorm.TheStormPlugin")
            .setLevel(Level.ERROR)
            .setMessage(new ParameterizedMessage("Could not save plot {} for {}", "p-1", "Alice"))
            .setSource(
                new StackTraceElement(
                    "com.shepherdjerred.thestorm.PlotStore", "save", "PlotStore.java", 88))
            .build();

    var parameterizedEvent = StormErrors.buildLogEvent(parameterized);
    assertThat(parameterizedEvent.getTag("logger"))
        .isEqualTo("com.shepherdjerred.thestorm.TheStormPlugin");
    assertThat(parameterizedEvent.getTag("template")).isEqualTo("Could not save plot {} for {}");
    assertThat(parameterizedEvent.getTag("sourceClass"))
        .isEqualTo("com.shepherdjerred.thestorm.PlotStore");
    assertThat(parameterizedEvent.getTag("sourceLine")).isEqualTo("88");
    assertThat(parameterizedEvent.getFingerprints())
        .containsExactly(
            "com.shepherdjerred.thestorm.TheStormPlugin", "Could not save plot {} for {}");
    assertThat(java.util.Objects.requireNonNull(parameterizedEvent.getMessage()).getFormatted())
        .isEqualTo("Could not save plot p-1 for Alice");

    var unparameterized =
        Log4jLogEvent.newBuilder()
            .setLoggerName("TheStorm")
            .setLevel(Level.ERROR)
            .setMessage(new SimpleMessage("Failed for player Alice"))
            .build();
    var unparameterizedEvent = StormErrors.buildLogEvent(unparameterized);
    assertThat(java.util.Objects.requireNonNull(unparameterizedEvent.getMessage()).getFormatted())
        .isEqualTo("Failed for player Alice");
    assertThat(unparameterizedEvent.getTag("template")).isEqualTo("message");
    assertThat(unparameterizedEvent.getFingerprints()).containsExactly("TheStorm", "message");

    var oversized =
        Log4jLogEvent.newBuilder()
            .setLoggerName("TheStorm")
            .setLevel(Level.ERROR)
            .setMessage(new ParameterizedMessage("x".repeat(210) + " {}", "val"))
            .build();
    assertThat(StormErrors.messageTemplate(oversized)).isEqualTo("message");
  }

  @Test
  void resolvesReleaseFromEnvironmentBeforePluginVersionFallback() {
    assertThat(
            StormErrors.resolveRelease(
                key ->
                    switch (key) {
                      case "SENTRY_RELEASE" -> "  release-1  ";
                      case "THE_STORM_RELEASE" -> "release-2";
                      default -> null;
                    },
                "0.1.0"))
        .isEqualTo("release-1");
    assertThat(
            StormErrors.resolveRelease(
                key -> "THE_STORM_RELEASE".equals(key) ? "2026.12.22" : null, "0.1.0"))
        .isEqualTo("2026.12.22");
    assertThat(StormErrors.resolveRelease(key -> "GIT_SHA".equals(key) ? "abc1234" : null, "0.1.0"))
        .isEqualTo("abc1234");
    assertThat(StormErrors.resolveRelease(key -> null, "0.1.0")).isEqualTo("0.1.0");
  }
}
