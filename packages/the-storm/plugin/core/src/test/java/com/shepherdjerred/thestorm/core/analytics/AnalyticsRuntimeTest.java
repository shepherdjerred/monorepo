package com.shepherdjerred.thestorm.core.analytics;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.lang.reflect.Proxy;
import java.net.http.HttpTimeoutException;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CompletionException;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class AnalyticsRuntimeTest {

  private static ComponentLogger recordingLogger(List<String> warns, List<String> errors) {
    return (ComponentLogger)
        Proxy.newProxyInstance(
            ComponentLogger.class.getClassLoader(),
            new Class<?>[] {ComponentLogger.class},
            (proxy, method, args) -> {
              var rendered = args == null ? "" : Arrays.toString(args);
              if ("warn".equals(method.getName())) {
                warns.add(rendered);
              } else if ("error".equals(method.getName())) {
                errors.add(rendered);
              } else if (method.getReturnType() == boolean.class) {
                return true;
              }
              return null;
            });
  }

  @Test
  void logsWarnForExpectedUpstreamHttpFailures(@TempDir Path dir) {
    var warns = new ArrayList<String>();
    var errors = new ArrayList<String>();
    try (var db = StormDatabase.open(dir.resolve("analytics.db"))) {
      var runtime =
          new AnalyticsRuntime(
              db, () -> Instant.parse("2026-12-22T00:00:00Z"), recordingLogger(warns, errors));

      runtime.reportFailure(
          "deliver; queued events will retry",
          new CompletionException(new AnalyticsTransportException(503)));
      runtime.reportFailure(
          "deliver; queued events will retry",
          new CompletionException(
              new AnalyticsTransportException(
                  "Analytics capture request failed",
                  new HttpTimeoutException("request timed out"))));

      assertThat(warns).hasSize(2);
      assertThat(warns.getFirst()).contains("HTTP 503");
      assertThat(warns.get(1)).contains("HttpTimeoutException: request timed out");
      assertThat(errors).isEmpty();
    }
  }

  @Test
  void logsErrorForUnexpectedFailures(@TempDir Path dir) {
    var warns = new ArrayList<String>();
    var errors = new ArrayList<String>();
    try (var db = StormDatabase.open(dir.resolve("analytics.db"))) {
      var runtime =
          new AnalyticsRuntime(
              db, () -> Instant.parse("2026-12-22T00:00:00Z"), recordingLogger(warns, errors));
      var failure = new IllegalStateException("sqlite write failed");

      runtime.reportFailure("persist", new CompletionException(failure));

      assertThat(errors).hasSize(1);
      assertThat(errors.getFirst()).contains("persist").contains("sqlite write failed");
      assertThat(warns).isEmpty();
    }
  }
}
