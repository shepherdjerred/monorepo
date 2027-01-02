package com.shepherdjerred.thestorm.sndbots.domain.tactics;

/**
 * Has the last word on the way a bot takes to where its thought sends it, and on nothing else.
 * Called on the think workers, for different bots at once but never twice at once for the same.
 */
@FunctionalInterface
public interface Wayfinder {

  /** The way tactics planned on the baked map. */
  Wayfinder AS_PLANNED = (thought, situation) -> thought;

  /**
   * {@code thought} by this way. If there is no way to where it was going, that is in its trace and
   * its memory as it is for one that tactics could not route.
   */
  Thought lead(Thought thought, Situation situation);
}
