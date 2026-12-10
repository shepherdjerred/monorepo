package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.stats.domain.Platform;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;

/**
 * Learns the skin of players the server has seen but who have no stored hash and are offline, one
 * Mojang session server lookup at a time. Lookups are spaced, capped per cycle, remembered per
 * player so one that cannot resolve is retried at most once per {@link Limits#retryAfter()}, and
 * stop for the cycle on a 429, 5xx or unexpected failure.
 */
public final class SkinBackfill {

  /** Fixed limits of the backfill; tests shorten them. */
  public record Limits(Duration spacing, Duration retryAfter, int maxLookupsPerCycle) {

    public static final Limits DEFAULT = new Limits(Duration.ofSeconds(2), Duration.ofDays(7), 100);

    public Limits {
      if (spacing.isNegative() || retryAfter.isNegative() || maxLookupsPerCycle < 1) {
        throw new IllegalArgumentException("limits must be non-negative with at least one lookup");
      }
    }
  }

  /** What one cycle did. {@code learned} are the players whose hash is now stored. */
  public record Outcome(
      int candidates,
      int lookedUp,
      List<UUID> learned,
      int unresolved,
      @Nullable String stoppedBy) {

    public static final Outcome NONE = new Outcome(0, 0, List.of(), 0, null);

    public Outcome {
      learned = List.copyOf(learned);
    }
  }

  private final StatsStore store;
  private final SkinProfileResolver resolver;
  private final InstantSource time;
  private final Logger logger;
  private final Limits limits;

  public record Dependencies(StatsStore store, SkinProfileResolver resolver, Limits limits) {}

  public SkinBackfill(Dependencies deps, InstantSource time, Logger logger) {
    this.store = deps.store();
    this.resolver = deps.resolver();
    this.limits = deps.limits();
    this.time = time;
    this.logger = logger;
  }

  /**
   * Looks up the players among {@code known} that are not in {@code online}, have no stored hash
   * and were not attempted within the retry window. Bedrock (Floodgate) UUIDs are never in the
   * Mojang database, so they are not asked about.
   */
  public CompletableFuture<Outcome> run(Collection<UUID> known, Set<UUID> online) {
    return store
        .readSkins()
        .thenCompose(stored -> {
          var retryBefore = time.instant().minus(limits.retryAfter());
          var candidates = new ArrayList<UUID>();
          for (var uuid : known) {
            if (candidates.size() >= limits.maxLookupsPerCycle()) {
              break;
            }
            var skin = stored.getOrDefault(uuid, StatsStore.Skin.UNKNOWN);
            if (!online.contains(uuid)
                && Platform.detect(uuid, null) == Platform.JAVA
                && skin.textureHash() == null
                && isDue(skin.lookupAttemptedAt(), retryBefore)) {
              candidates.add(uuid);
            }
          }
          return lookUp(candidates);
        })
        .whenComplete((outcome, failure) -> {
          if (failure != null) {
            logger.warn("Stats skin backfill could not read stored skins", failure);
          }
        });
  }

  private static boolean isDue(@Nullable Instant attemptedAt, Instant retryBefore) {
    return attemptedAt == null || !attemptedAt.isAfter(retryBefore);
  }

  private CompletableFuture<Outcome> lookUp(List<UUID> candidates) {
    if (candidates.isEmpty()) {
      return CompletableFuture.completedFuture(Outcome.NONE);
    }
    var cycle = new Cycle(candidates.size());
    CompletableFuture<Void> chain = CompletableFuture.completedFuture(null);
    for (var uuid : candidates) {
      chain =
          chain.thenCompose(ignored ->
              cycle.stoppedBy == null
                  ? lookUpOne(uuid, cycle)
                  : CompletableFuture.completedFuture(null));
    }
    return chain.thenApply(ignored -> {
      var outcome =
          new Outcome(
              candidates.size(), cycle.lookedUp, cycle.learned, cycle.unresolved, cycle.stoppedBy);
      logger.info(
          "Stats skin backfill looked up {} of {} candidates: {} learned, {} unresolved{}",
          outcome.lookedUp(),
          outcome.candidates(),
          outcome.learned().size(),
          outcome.unresolved(),
          outcome.stoppedBy() == null ? "" : ", stopped: " + outcome.stoppedBy());
      return outcome;
    });
  }

  private CompletableFuture<Void> lookUpOne(UUID uuid, Cycle cycle) {
    cycle.lookedUp++;
    return resolver
        .lookup(uuid)
        .thenCompose(lookup -> record(uuid, lookup, cycle))
        .exceptionally(failure -> {
          logger.warn("Stats skin backfill lookup for {} failed", uuid, failure);
          cycle.stoppedBy = "unexpected failure";
          return null;
        })
        .thenCompose(
            ignored -> cycle.stoppedBy == null ? pause() : CompletableFuture.completedFuture(null));
  }

  private CompletableFuture<Void> record(
      UUID uuid, SkinProfileResolver.Lookup lookup, Cycle cycle) {
    var now = time.instant();
    return switch (lookup) {
      case SkinProfileResolver.Lookup.Found found -> recordFound(uuid, found, now, cycle);
      case SkinProfileResolver.Lookup.Unresolvable _ -> recordUnresolved(uuid, now, cycle);
      case SkinProfileResolver.Lookup.RateLimited _ -> recordRateLimited(uuid, now, cycle);
      case SkinProfileResolver.Lookup.ServerError error -> stopOnServerError(error, cycle);
    };
  }

  private CompletableFuture<Void> recordFound(
      UUID uuid, SkinProfileResolver.Lookup.Found found, Instant now, Cycle cycle) {
    return store
        .recordSkinLookup(uuid, found.textureHash(), now)
        .thenRun(() -> {
          if (found.textureHash() != null) {
            cycle.learned.add(uuid);
          }
        });
  }

  private CompletableFuture<Void> recordUnresolved(UUID uuid, Instant now, Cycle cycle) {
    cycle.unresolved++;
    return store.recordSkinLookup(uuid, null, now);
  }

  private CompletableFuture<Void> recordRateLimited(UUID uuid, Instant now, Cycle cycle) {
    cycle.stoppedBy = "HTTP 429";
    return store.recordSkinLookup(uuid, null, now);
  }

  private static CompletableFuture<Void> stopOnServerError(
      SkinProfileResolver.Lookup.ServerError error, Cycle cycle) {
    cycle.stoppedBy = "HTTP " + error.status();
    return CompletableFuture.completedFuture(null);
  }

  private CompletableFuture<Void> pause() {
    return CompletableFuture.runAsync(
        () -> {},
        CompletableFuture.delayedExecutor(limits.spacing().toMillis(), TimeUnit.MILLISECONDS));
  }

  private static final class Cycle {
    private final List<UUID> learned;
    private int lookedUp;
    private int unresolved;
    private volatile @Nullable String stoppedBy;

    private Cycle(int expected) {
      this.learned = new ArrayList<>(expected);
    }
  }
}
