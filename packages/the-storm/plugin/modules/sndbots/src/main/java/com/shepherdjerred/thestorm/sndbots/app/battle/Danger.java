package com.shepherdjerred.thestorm.sndbots.app.battle;

import java.util.Optional;
import java.util.UUID;

/**
 * Something about to blow up.
 *
 * @param at where it is
 * @param radius how far it hurts, in blocks
 * @param carrier the bot carrying it, which does not run from it
 */
public record Danger(Spot at, double radius, Optional<UUID> carrier) {

  public Danger {
    if (!(radius > 0)) throw new IllegalArgumentException("a danger needs a radius: " + radius);
  }
}
