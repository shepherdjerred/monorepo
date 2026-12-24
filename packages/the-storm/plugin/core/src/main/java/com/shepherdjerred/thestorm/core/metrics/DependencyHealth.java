package com.shepherdjerred.thestorm.core.metrics;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;

/**
 * Counts one outside dependency's requests and reports an outage once instead of once per retry: a
 * warning when it starts, one error (which reaches Errors) when it outlasts its {@link Tolerance},
 * and an info line when the dependency answers again. Safe to call from any thread.
 */
public final class DependencyHealth {

  static final String REQUESTS = "thestorm_dependency_requests_total";
  private static final String SUCCESS = "success";
  private static final String FAILURE = "failure";

  /** The services the plugin calls while it runs. */
  public enum Dependency {
    STATS_EXPORT("stats_export", "Stats export"),
    LIVE_MAP_PRESENCE("live_map_presence", "Live map presence"),
    STORM_ACCOUNT_SYNC("storm_account_sync", "Storm Account sync"),
    STORM_ACCOUNT_POLL("storm_account_poll", "Storm Account polling"),
    DISCORD_ROLES("discord_roles", "Discord role mirroring");

    private final String label;
    private final String title;

    // One template per dependency, because Errors groups log events by template.
    private final String firstFailure;
    private final String outage;

    Dependency(String label, String title) {
      this.label = label;
      this.title = title;
      this.firstFailure = title + " failed and will be retried: {}";
      this.outage = title + " is failing ({} in a row): {}";
    }
  }

  /** How many failures in a row, over how long, stay a warning. */
  public record Tolerance(int failures, Duration outage) {

    /** Retried requests: riding out a deploy or a restart of the other side is not an error. */
    public static final Tolerance TRANSIENT = new Tolerance(3, Duration.ofMinutes(5));

    /** Faults no retry can fix, such as a missing permission. */
    public static final Tolerance NONE = new Tolerance(1, Duration.ZERO);

    public Tolerance {
      if (failures < 1 || outage.isNegative()) {
        throw new IllegalArgumentException("tolerance needs a failure count and a duration");
      }
    }
  }

  /** Where outages are reported, and the clock that times them. */
  public record Reporter(InstantSource time, Logger logger) {}

  private final GameMetrics.Counter requests;
  private final Dependency dependency;
  private final Tolerance tolerance;
  private final InstantSource time;
  private final Logger logger;
  private @Nullable Instant failingSince;
  private int failures;
  private boolean escalated;

  public DependencyHealth(
      GameMetrics metrics, Dependency dependency, Tolerance tolerance, Reporter reporter) {
    this.requests =
        metrics.counter(
            REQUESTS,
            "Requests to services the plugin depends on, by outcome.",
            List.of("dependency", "outcome"));
    this.dependency = dependency;
    this.tolerance = tolerance;
    this.time = reporter.time();
    this.logger = reporter.logger();
    // Prometheus cannot see an increase from a series that did not exist yet.
    requests.add(0L, dependency.label, SUCCESS);
    requests.add(0L, dependency.label, FAILURE);
  }

  /** One dependency of a running module, counted in the shared registry. */
  public static DependencyHealth of(
      ModuleContext context, Dependency dependency, Tolerance tolerance) {
    return new DependencyHealth(
        context.services().require(GameMetrics.class),
        dependency,
        tolerance,
        new Reporter(context.time(), context.logger()));
  }

  public void succeeded() {
    requests.increment(dependency.label, SUCCESS);
    synchronized (this) {
      if (failingSince == null) {
        return;
      }
      logger.info("{} recovered after {} failures in a row", dependency.title, failures);
      failingSince = null;
      failures = 0;
      escalated = false;
    }
  }

  /** Records a failed request. {@code reason} stays in the server log. */
  public void failed(String reason, @Nullable Throwable cause) {
    requests.increment(dependency.label, FAILURE);
    synchronized (this) {
      var now = time.instant();
      var since = failingSince == null ? now : failingSince;
      failingSince = since;
      failures++;
      var tolerated =
          failures < tolerance.failures()
              || Duration.between(since, now).compareTo(tolerance.outage()) < 0;
      if (!tolerated && !escalated) {
        escalated = true;
        logger.error(dependency.outage, failures, reason, cause);
      } else if (failures == 1) {
        logger.warn(dependency.firstFailure, reason, cause);
      }
    }
  }
}
