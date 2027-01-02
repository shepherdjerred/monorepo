package com.shepherdjerred.thestorm.landmarks.adapter.paper.rooms;

import java.util.List;
import java.util.Optional;
import org.bukkit.entity.Player;

/** What has to be done in one room. */
interface Task {

  /** How a task stands after a look at it. */
  enum Result {
    OPEN,
    /** The guards of the room wake up. */
    WAKE,
    SOLVED
  }

  /** Looks at the players in the room. Called every tick while there are any and no guard lives. */
  Result tick(List<Player> inside);

  /** Takes everything it shows out of the world. It is shown again at the next tick. */
  void hide();

  /** What players read when it wakes the guards. */
  String alarm();

  /** What the boss bar says while it is open, instead of how many rooms are solved. */
  default Optional<String> bar() {
    return Optional.empty();
  }

  /** How much of it is done, 0 to 1. */
  default double progress() {
    return 0;
  }
}
