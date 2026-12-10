package com.shepherdjerred.thestorm.mobs.app;

import java.time.Duration;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Read-only personal protection, usable by onboarding without Paper or storage access. */
public interface BeginnerStatus {
  CompletableFuture<Status> status(UUID player);

  /** Main-thread cached status; empty while initial storage or flag evaluation is loading. */
  Optional<Status> current(UUID player);

  /** A survival NPC cannot start an encounter until the human's allowance is known. */
  default boolean protectsFromNpcs(UUID player) {
    return current(player).map(Status::protectsFromNpcs).orElse(true);
  }

  /**
   * One player's allowance at a moment.
   *
   * @param progress how far wilderness difficulty has returned to normal, from 0 to 1
   * @param mobCap how many ordinary mobs may gather near or fight the player while protected
   */
  record Status(
      boolean enabled,
      Duration active,
      Duration calmFor,
      Duration normalAfter,
      double damageMultiplier,
      double progress,
      int mobCap) {
    public Status {
      if (!Double.isFinite(progress) || progress < 0 || progress > 1) {
        throw new IllegalArgumentException("progress must be between 0 and 1");
      }
    }

    /** The NPC truce stays whole for the full allowance, then ends at once. */
    public boolean protectsFromNpcs() {
      return enabled && active.compareTo(normalAfter) < 0;
    }

    /**
     * How much of the beginner's gentler treatment is left: 1 while calm, easing to 0 at the end.
     */
    public double strength() {
      return protectsFromNpcs() ? 1 - progress : 0;
    }
  }
}
