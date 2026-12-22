package com.shepherdjerred.thestorm;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.expansion.FlagProviderUnavailableException;
import io.sentry.SentryEvent;
import io.sentry.SentryOptions;
import io.sentry.protocol.Request;
import io.sentry.protocol.SentryException;
import io.sentry.protocol.User;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.apache.logging.log4j.Level;
import org.apache.logging.log4j.core.impl.Log4jLogEvent;
import org.apache.logging.log4j.message.ParameterizedMessage;
import org.apache.logging.log4j.message.SimpleMessage;
import org.junit.jupiter.api.Test;

class StormErrorsTest {
  @Test
  void removesPlayerDataFromExceptionEvents() {
    var event = new SentryEvent();
    var exception = new SentryException();
    exception.setValue("player secret");
    event.setExceptions(List.of(exception));
    event.setUser(new User());
    event.setRequest(new Request());
    event.setExtras(Map.of("player", "secret"));

    StormErrors.sanitize(event);

    assertThat(exception.getValue()).isEqualTo("[redacted]");
    assertThat(event.getUser()).isNull();
    assertThat(event.getRequest()).isNull();
    assertThat(event.getExtras()).isNull();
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
    assertThat(sentryEx.getValue()).isEqualTo("[redacted]");

    var byThrowable =
        new SentryEvent(
            new RuntimeException(new FlagProviderUnavailableException(new IOException("down"))));
    StormErrors.sanitize(byThrowable);
    assertThat(byThrowable.getFingerprints()).containsExactly("FlagProviderUnavailableException");
  }

  @Test
  void buildsSafeNonPiiTagsAndFingerprintForExceptionlessErrorLogs() {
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
    assertThat(java.util.Objects.requireNonNull(parameterizedEvent.getTags()).values())
        .noneMatch(value -> value.contains("Alice") || value.contains("p-1"));

    var unparameterized =
        Log4jLogEvent.newBuilder()
            .setLoggerName("TheStorm")
            .setLevel(Level.ERROR)
            .setMessage(new SimpleMessage("Failed for player Alice"))
            .build();
    var unparameterizedEvent = StormErrors.buildLogEvent(unparameterized);
    assertThat(unparameterizedEvent.getTag("template")).isEqualTo("message");
    assertThat(unparameterizedEvent.getFingerprints()).containsExactly("TheStorm", "message");

    var oversized =
        Log4jLogEvent.newBuilder()
            .setLoggerName("TheStorm")
            .setLevel(Level.ERROR)
            .setMessage(new ParameterizedMessage("x".repeat(210) + " {}", "val"))
            .build();
    assertThat(StormErrors.safeMessageTemplate(oversized)).isEqualTo("message");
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
