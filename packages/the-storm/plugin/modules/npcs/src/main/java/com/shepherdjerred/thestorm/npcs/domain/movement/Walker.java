package com.shepherdjerred.thestorm.npcs.domain.movement;

import com.shepherdjerred.thestorm.npcs.domain.brain.Intent;
import com.shepherdjerred.thestorm.npcs.domain.geo.Vec3;
import java.util.Optional;

/**
 * One NPC's movement state.
 *
 * @param intent what it is doing
 * @param stop the patrol stop it is heading to or resting at; 0 for other intents
 * @param phase where it is in getting there
 */
public record Walker(Intent intent, int stop, Phase phase) {

  /** Where the NPC is in reaching its current destination. */
  public sealed interface Phase {

    /** At the destination until {@code until} (a tick; {@link Long#MAX_VALUE} for good). */
    record Resting(long until) implements Phase {}

    /** Waiting for the navigator to find a path before {@code deadline}. */
    record Planning(Vec3 target, long deadline, double startDistance, int replans)
        implements Phase {}

    /** Resting somewhere short of a blocked patrol stop before moving on to the next stop. */
    record Blocked(long until) implements Phase {}

    /**
     * Following a real path. The initial distance determines whether a short path made progress.
     */
    record Following(Vec3 target, double startDistance, int replans) implements Phase {}

    /** Waiting in place before another attempt at the same destination. */
    record Retrying(Vec3 target, long at, int attempt) implements Phase {
      Retrying(Vec3 target, long at) {
        this(target, at, 0);
      }
    }
  }

  /** The destination the navigator should find a path to, while one is wanted. */
  public Optional<Vec3> pathTarget() {
    return switch (phase) {
      case Phase.Planning(var target, var _, var _, var _) -> Optional.of(target);
      case Phase.Following(var target, var _, var _) -> Optional.of(target);
      case Phase.Resting _, Phase.Blocked _, Phase.Retrying _ -> Optional.empty();
    };
  }

  /** Whether the navigator has an active trip. */
  public boolean moving() {
    return phase instanceof Phase.Planning || phase instanceof Phase.Following;
  }
}
