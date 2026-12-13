package com.shepherdjerred.thestorm.snd.adapter.remote;

import java.net.URI;

/**
 * The managed {@code the-storm-snd-killstreaks-enabled} flag: killstreak rewards, per player. The
 * identifier is checked against the shared flag inventory at build time.
 */
public final class FlagsSndKillstreaksGate {

  private static final String FLAG_KEY = "the-storm-snd-killstreaks-enabled";

  private FlagsSndKillstreaksGate() {}

  /** The flag at {@code base} in {@code deployment}, evaluated in {@code world}. */
  public static FlagsPlayerFlag create(URI base, String deployment, String world) {
    return new FlagsPlayerFlag(base, deployment, world, FLAG_KEY);
  }
}
