package com.shepherdjerred.thestorm.war.domain;

/** Why a squad was given another order. */
public enum Cause {
  /** It took its chunk. */
  TAKEN(true),
  /** Its chunk can no longer be taken from where its side stands. */
  CLOSED(true),
  /** The chunk it held was lost. */
  LOST(true),
  /** The front moved on from the chunk it held. */
  BEHIND(true),
  /** Attackers it was holding a chunk against have been gone for a while. */
  REPELLED(true),
  /** It is strong enough again. */
  RECOVERED(true),
  /** It lost too many. */
  BEATEN(true),
  /** The enemy came to where it was coming together. */
  CHASED(true),
  /** Another chunk of its side's is under attack, and its own is not. */
  ALARM(false),
  /** Another chunk is clearly better to take. */
  BETTER(false),
  /** It could not get to its chunk, or not with enough. */
  STALLED(false),
  /** The player it went along with has gone. */
  LEADERLESS(true),
  /** Too few of it could come together, so it joined another. */
  MERGED(false),
  /** Its squad had become big enough for two. */
  SPLIT(false);

  private final boolean done;

  Cause(boolean done) {
    this.done = done;
  }

  /** Whether its last order was over, rather than broken off. */
  public boolean done() {
    return done;
  }
}
