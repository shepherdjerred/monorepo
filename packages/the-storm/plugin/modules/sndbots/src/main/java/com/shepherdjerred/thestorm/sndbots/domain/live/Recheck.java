package com.shepherdjerred.thestorm.sndbots.domain.live;

/**
 * Whether the steps just ahead can still be made as planned.
 *
 * @param verdict what became of the first step that changed
 * @param sound how many steps before it hold
 */
public record Recheck(Verdict verdict, int sound) {
  public enum Verdict {
    HOLDS,
    /** Still possible, but it takes longer now. */
    DEARER,
    BLOCKED
  }

  public boolean holds() {
    return verdict == Verdict.HOLDS;
  }
}
