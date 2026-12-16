package com.shepherdjerred.thestorm;

import static org.assertj.core.api.Assertions.assertThat;

import io.sentry.SentryEvent;
import io.sentry.protocol.Request;
import io.sentry.protocol.SentryException;
import io.sentry.protocol.User;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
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
            StormErrors.resolveDsn(
                key ->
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
}
