package com.shepherdjerred.thestorm.stats.domain;

import java.util.Optional;
import java.util.Set;
import org.jspecify.annotations.Nullable;

/**
 * Decides whether a completed world change took a route the server offers. The survival overworlds
 * ({@code world}, {@code frontier}, {@code map2}, {@code skylands}) are reached from survival play
 * by a plugin travel feature (essentials, the travel hub, Stargates), a respawn, leaving the End,
 * or a Nether portal back to the overworld the player entered the Nether from. Leaving a minigame
 * or creative world is the sealed world's own exit and always expected.
 */
public final class WorldChanges {

  private static final Set<WorldBucket> OVERWORLDS =
      Set.of(WorldBucket.WORLD, WorldBucket.FRONTIER, WorldBucket.MAP2, WorldBucket.SKYLANDS);
  private static final Set<WorldBucket> SURVIVAL =
      Set.of(
          WorldBucket.WORLD,
          WorldBucket.FRONTIER,
          WorldBucket.MAP2,
          WorldBucket.SKYLANDS,
          WorldBucket.WORLD_NETHER,
          WorldBucket.WORLD_THE_END);

  private WorldChanges() {}

  /**
   * One change.
   *
   * @param from the world left
   * @param to the world reached
   * @param cause how the server moved the player
   * @param routed whether a plugin travel feature declared the move
   * @param netherOrigin the overworld saved for the way out of the Nether, if any
   */
  public record Change(
      WorldBucket from,
      WorldBucket to,
      WorldChangeCause cause,
      boolean routed,
      @Nullable WorldBucket netherOrigin) {}

  /** The anomaly {@code change} shows, or empty when it took an offered route. */
  public static Optional<WorldChangeAnomaly> anomaly(Change change) {
    var to = change.to();
    if (!OVERWORLDS.contains(to) || to == change.from() || !SURVIVAL.contains(change.from())) {
      return Optional.empty();
    }
    if (change.from() == WorldBucket.WORLD_NETHER
        && (change.cause() == WorldChangeCause.NETHER_PORTAL
            || change.cause() == WorldChangeCause.ENDER_PEARL)) {
      var origin = change.netherOrigin();
      if (origin == null) {
        return Optional.of(WorldChangeAnomaly.NETHER_ORIGIN_MISSING);
      }
      return origin == to
          ? Optional.empty()
          : Optional.of(WorldChangeAnomaly.NETHER_ORIGIN_MISMATCH);
    }
    var sanctioned =
        change.routed()
            || change.cause() == WorldChangeCause.RESPAWN
            || (change.from() == WorldBucket.WORLD_THE_END
                && (change.cause() == WorldChangeCause.END_PORTAL
                    // Paper reports the End's exit portal this way after the credits.
                    || change.cause() == WorldChangeCause.UNKNOWN));
    return sanctioned ? Optional.empty() : Optional.of(WorldChangeAnomaly.UNSANCTIONED_ENTRY);
  }
}
