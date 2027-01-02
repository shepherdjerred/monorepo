package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.sim.Sighting;
import java.util.List;
import java.util.Locale;
import java.util.function.Predicate;

/** A few automatons sent from one place to another, over ground that may be in their way. */
enum Trial {
  /** One across town as it was built, from anywhere to anywhere. */
  WALK(1, 120),
  /** A squad over ground hit by ten large blasts. */
  CRATERED(5, 180),
  /** One at the bottom of a pit it cannot walk or jump out of. */
  PIT(1, 60),
  /** One sealed in stone. */
  WALLED(1, 60),
  /** One before a trench right across the town, too wide to leap. */
  TRENCH(1, 60),
  /** A squad before a river right across the town. */
  RIVER(5, 120);

  private final int squad;
  private final int limit;

  Trial(int squad, int limit) {
    this.squad = squad;
    this.limit = limit;
  }

  String key() {
    return name().toLowerCase(Locale.ROOT);
  }

  /** How many take part. */
  int squad() {
    return squad;
  }

  /** How many seconds they get. */
  int limit() {
    return limit;
  }

  /**
   * What is asked.
   *
   * @param starts where each begins
   * @param goal the chunk they are sent to
   * @param post where in it
   * @param through whether one is past what was in its way or, where nothing is, has arrived
   */
  record Mission(List<Spot> starts, Cell goal, Spot post, Predicate<Sighting> through) {}
}
