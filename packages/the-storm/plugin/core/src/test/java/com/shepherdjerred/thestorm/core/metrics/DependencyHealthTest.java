package com.shepherdjerred.thestorm.core.metrics;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.metrics.DependencyHealth.Dependency;
import com.shepherdjerred.thestorm.core.metrics.DependencyHealth.Tolerance;
import java.lang.reflect.Proxy;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.slf4j.Logger;
import org.slf4j.event.Level;

/** One outage is one warning, at most one error, and one recovery line. */
final class DependencyHealthTest {

  private final GameMetrics metrics = new GameMetrics();
  private final Log log = new Log();
  private Instant now = Instant.parse("2026-12-23T20:00:00Z");

  @Test
  void bothOutcomesExistBeforeTheFirstRequest() {
    var _ = health(Tolerance.TRANSIENT);

    assertThat(counts())
        .containsEntry(List.of("stats_export", "success"), 0L)
        .containsEntry(List.of("stats_export", "failure"), 0L);
  }

  @Test
  void aShortOutageOnlyWarnsOnceAndRecovers() {
    var health = health(Tolerance.TRANSIENT);
    for (int i = 0; i < 20; i++) {
      health.failed("HTTP 503", null);
      now = now.plusSeconds(3);
    }
    health.succeeded();
    health.succeeded();

    assertThat(log.levels).containsExactly(Level.WARN, Level.INFO);
    assertThat(counts())
        .containsEntry(List.of("stats_export", "success"), 2L)
        .containsEntry(List.of("stats_export", "failure"), 20L);
  }

  @Test
  void aLongOutageIsOneErrorNamingTheDependencyInItsTemplate() {
    var health = health(Tolerance.TRANSIENT);
    for (int i = 0; i < 60; i++) {
      health.failed("HTTP 503", null);
      now = now.plusSeconds(15);
    }

    assertThat(log.levels).containsExactly(Level.WARN, Level.ERROR);
    assertThat(log.templates.getLast()).startsWith("Stats export").doesNotContain("503");
  }

  @Test
  void twoFailuresFarApartAreNotYetAnOutage() {
    var health = health(Tolerance.TRANSIENT);
    health.failed("HTTP 503", null);
    now = now.plus(Duration.ofHours(1));
    health.failed("HTTP 503", null);

    assertThat(log.levels).containsExactly(Level.WARN);
  }

  @Test
  void aFaultNoRetryCanFixIsAnErrorAtOnceAndAgainAfterRecovery() {
    var health = health(Tolerance.NONE);
    health.failed("needs Manage Roles", null);
    health.failed("needs Manage Roles", null);
    health.succeeded();
    health.failed("needs Manage Roles", null);

    assertThat(log.levels).containsExactly(Level.ERROR, Level.INFO, Level.ERROR);
  }

  private DependencyHealth health(Tolerance tolerance) {
    return new DependencyHealth(
        metrics,
        Dependency.STATS_EXPORT,
        tolerance,
        new DependencyHealth.Reporter(() -> now, log.logger()));
  }

  private Map<List<String>, Long> counts() {
    return metrics.counters().getFirst().values();
  }

  /** Records the level and template of each logged line. */
  private static final class Log {
    private final List<Level> levels = new ArrayList<>();
    private final List<String> templates = new ArrayList<>();

    Logger logger() {
      return (Logger)
          Proxy.newProxyInstance(
              Logger.class.getClassLoader(),
              new Class<?>[] {Logger.class},
              (proxy, method, arguments) -> {
                levels.add(Level.valueOf(method.getName().toUpperCase(Locale.ROOT)));
                templates.add((String) arguments[0]);
                return null;
              });
    }
  }
}
