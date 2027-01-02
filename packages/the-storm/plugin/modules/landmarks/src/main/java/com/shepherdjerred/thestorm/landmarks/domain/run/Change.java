package com.shepherdjerred.thestorm.landmarks.domain.run;

import java.time.Instant;
import java.util.Set;
import java.util.UUID;

/** What just happened to a run. The server acts on these in order. */
public sealed interface Change {

  /** Somebody reached the start. */
  record Started() implements Change {}

  /** A player takes part from now on. */
  record Joined(UUID player) implements Change {}

  /** A player came after the boss appeared, and takes no part in this run. */
  record TooLate(UUID player) implements Change {}

  /** The next step begins; 0 is the first. */
  record StepBegan(int step) implements Change {}

  /**
   * The last step is done.
   *
   * @param winners who has earned the reward: those still inside, and those who fell in the last
   *     fight and have not left since
   * @param ready when the event can be played again
   */
  record Won(Set<UUID> winners, Instant ready) implements Change {
    public Won {
      winners = Set.copyOf(winners);
    }
  }

  /** Everyone has been gone or dead for too long. The event starts over. */
  record Abandoned() implements Change {}
}
