package com.shepherdjerred.thestorm.war.domain;

import java.util.OptionalInt;

/**
 * What explosives cost the players who use them.
 *
 * @param base how much TNT something of potency 1 takes; a satchel is one. Anything of potency n
 *     takes n squared times as much
 * @param free whether nothing is taken and nobody needs any; the cost is still shown
 */
public record Tnt(int base, boolean free) {

  public Tnt {
    if (base < 1) throw new IllegalArgumentException("explosives take TNT");
  }

  /** What something of potency {@code times} costs. */
  public int cost(int times) {
    return base * times * times;
  }

  /**
   * How much to take from somebody carrying {@code carried} for something of potency {@code times};
   * nothing at all when they cannot pay for it.
   */
  public OptionalInt take(int carried, int times) {
    if (free) return OptionalInt.of(0);
    var cost = cost(times);
    return carried < cost ? OptionalInt.empty() : OptionalInt.of(cost);
  }
}
