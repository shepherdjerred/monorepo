package com.shepherdjerred.thestorm.snd.adapter.remote;

import java.net.URI;

/**
 * The managed {@code the-storm-snd-kits-enabled} flag: the full kit list, the kit shop and the
 * weekly free rotation, per player. The identifier is checked against the shared flag inventory at
 * build time.
 */
public final class FlagsSndKitsGate {

  private static final String FLAG_KEY = "the-storm-snd-kits-enabled";

  private FlagsSndKitsGate() {}

  /** The flag at {@code base} in {@code deployment}, evaluated in {@code world}. */
  public static FlagsPlayerFlag create(URI base, String deployment, String world) {
    return new FlagsPlayerFlag(base, deployment, world, FLAG_KEY);
  }
}
