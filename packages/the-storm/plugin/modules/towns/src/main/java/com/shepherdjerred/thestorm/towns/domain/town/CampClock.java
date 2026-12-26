package com.shepherdjerred.thestorm.towns.domain.town;

import java.time.Instant;

/**
 * What a sweep should do with one camp. A member who is online refreshes the clock. Otherwise the
 * camp warns once inside the warning window, then lapses when its protection has passed. A camp's
 * protection grows with the days it has been active ({@link CampPolicy#idleFor}).
 */
public final class CampClock {

  /** What the sweep should do. */
  public enum Action {
    /** Leave the stored clock as it is. */
    NONE,
    /** A member is online, so the idle clock starts again. */
    REFRESH,
    /** Tell online members that the camp is close to lapsing. */
    WARN,
    /** Remove the camp and release its claims. */
    LAPSE
  }

  private CampClock() {}

  /**
   * The action for {@code camp} at {@code now}. {@code anyoneOnline} is true when one of its
   * members is on the server.
   */
  public static Action decide(Town camp, Instant now, boolean anyoneOnline, CampPolicy policy) {
    if (!camp.isCamp()) {
      return Action.NONE;
    }
    if (anyoneOnline) {
      return Action.REFRESH;
    }
    var lapseAt = lapsesAt(camp, policy);
    if (!now.isBefore(lapseAt)) {
      return Action.LAPSE;
    }
    var warnAt = lapseAt.minus(policy.warn());
    return !now.isBefore(warnAt) && !camp.expiryWarned() ? Action.WARN : Action.NONE;
  }

  /**
   * When {@code camp} lapses if nobody is seen again: its protection for the days it has been
   * active, counted from when a member was last seen, or later if staff have kept it for longer.
   */
  public static Instant lapsesAt(Town camp, CampPolicy policy) {
    var earned =
        camp.lastActive().orElseGet(camp::createdAt).plus(policy.idleFor(camp.activeDays()));
    return camp.grants().keptUntil().filter(earned::isBefore).orElse(earned);
  }
}
