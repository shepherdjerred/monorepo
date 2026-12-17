package com.shepherdjerred.thestorm.core.world;

import com.shepherdjerred.thestorm.core.module.Services;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.jspecify.annotations.Nullable;

/**
 * Which {@link TravelRoute} is about to move each player. A travel feature marks the player
 * immediately before its teleport; the stats module takes the mark when the move changes the
 * player's world. A mark that no world change takes within {@link #LIFETIME} is ignored, so a
 * refused or same-world trip cannot label a later one. Published by the plugin as a core service;
 * safe from any thread.
 */
public final class TravelIntents {

  /** How long a mark waits for its world change: long enough for a teleport warmup and load. */
  public static final Duration LIFETIME = Duration.ofSeconds(30);

  private record Mark(TravelRoute route, Instant at) {}

  private final InstantSource time;
  private final Map<UUID, Mark> marks = new ConcurrentHashMap<>();

  public TravelIntents(InstantSource time) {
    this.time = time;
  }

  /** Marks {@code player}'s next world change as {@code route}, replacing an earlier mark. */
  public void mark(UUID player, TravelRoute route) {
    marks.put(player, new Mark(route, time.instant()));
  }

  /**
   * Marks {@code player} as {@code route} unless a live mark exists. Essentials uses this for its
   * own kinds, so a caller that routed through it (a Stargate, the travel hub) keeps its label.
   */
  public void markIfAbsent(UUID player, TravelRoute route) {
    var now = time.instant();
    marks.compute(
        player, (ignored, existing) -> live(existing, now) ? existing : new Mark(route, now));
  }

  /** Removes and returns {@code player}'s live mark. */
  public Optional<TravelRoute> take(UUID player) {
    var mark = marks.remove(player);
    if (mark == null || !live(mark, time.instant())) {
      return Optional.empty();
    }
    return Optional.of(mark.route());
  }

  /** Drops {@code player}'s mark, for example when they leave. */
  public void forget(UUID player) {
    marks.remove(player);
  }

  /** Marks {@code player} through the published service, when the plugin publishes one. */
  public static void mark(Services services, UUID player, TravelRoute route) {
    services.find(TravelIntents.class).ifPresent(intents -> intents.mark(player, route));
  }

  private static boolean live(@Nullable Mark mark, Instant now) {
    return mark != null && !mark.at().plus(LIFETIME).isBefore(now);
  }
}
