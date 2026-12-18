package com.shepherdjerred.thestorm.towns.domain.lock;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import java.util.Optional;

/**
 * What a player hears on joining a town or camp about the locks their new mates can now open. A new
 * lock opens for its owner's town or camp, so locks made while the player had none start opening
 * for the mates they join.
 */
public final class JoinShareNotice {

  private JoinShareNotice() {}

  /**
   * The notice for a player with {@code shared} locks shared with their town, joining a camp when
   * {@code camp} and a town otherwise; empty when none are shared.
   */
  public static Optional<String> text(int shared, boolean camp) {
    if (shared < 0) {
      throw new IllegalArgumentException("a lock count is not negative: " + shared);
    }
    if (shared == 0) {
      return Optional.empty();
    }
    var group = camp ? TownsCopy.lockJoinShareCamp() : TownsCopy.lockJoinShareTown();
    return Optional.of(
        shared == 1
            ? TownsCopy.lockJoinShareOne(group, shared)
            : TownsCopy.lockJoinShareMany(group, shared));
  }
}
