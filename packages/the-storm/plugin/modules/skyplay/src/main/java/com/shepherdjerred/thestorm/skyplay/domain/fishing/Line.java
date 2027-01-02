package com.shepherdjerred.thestorm.skyplay.domain.fishing;

import com.shepherdjerred.thestorm.skyplay.domain.fishing.FishingConfig.Bite;
import java.time.Duration;
import java.util.random.RandomGenerator;

/** A line that hangs in the void: it waits, something bites, and it gets away if nobody reels. */
public final class Line {

  private static final long TICK = 50;

  /** What changed in a tick. */
  public enum Change {
    NONE,
    BITE,
    GOT_AWAY
  }

  /**
   * What shortens the wait.
   *
   * @param lure the rod's level of Lure
   * @param share the part of the wait that the angler's skill leaves
   */
  public record Help(int lure, double share) {}

  private final Bite bite;
  private final Help help;
  private final RandomGenerator random;
  private boolean biting;
  private int left;

  public Line(Bite bite, Help help, RandomGenerator random) {
    this.bite = bite;
    this.help = help;
    this.random = random;
    this.left = wait(bite, help, random);
  }

  private static int wait(Bite bite, Help help, RandomGenerator random) {
    var least = ticks(bite.least());
    var most = Math.max(least, ticks(bite.most()) - help.lure() * ticks(bite.perLure()));
    return Math.max(1, (int) Math.round((least + random.nextInt(most - least + 1)) * help.share()));
  }

  /** Lets one tick pass. */
  public Change tick() {
    left--;
    if (left > 0) {
      return Change.NONE;
    }
    biting = !biting;
    left = biting ? ticks(bite.held()) : wait(bite, help, random);
    return biting ? Change.BITE : Change.GOT_AWAY;
  }

  /** Whether reeling in now brings something up. */
  public boolean biting() {
    return biting;
  }

  private static int ticks(Duration duration) {
    return Math.toIntExact(duration.toMillis() / TICK);
  }
}
