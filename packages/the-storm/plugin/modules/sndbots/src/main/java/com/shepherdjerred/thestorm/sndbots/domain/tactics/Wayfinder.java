package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import com.shepherdjerred.thestorm.sndbots.domain.world.Decision;

/**
 * Has the last word on the way a bot takes to where its thought sends it, and on nothing else.
 * Called on the think workers, for different bots at once but never twice at once for the same.
 */
@FunctionalInterface
public interface Wayfinder {

  /** The way tactics planned on the baked map. */
  Wayfinder AS_PLANNED = (thought, situation) -> thought.decision();

  /** The decision of {@code thought}, by this way. */
  Decision lead(Thought thought, Situation situation);
}
