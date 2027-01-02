package com.shepherdjerred.thestorm.skygear.domain;

import java.util.random.RandomGenerator;

/**
 * One broken block of the glass that holds Skyglass.
 *
 * @param placed a player or a mechanism put it there
 * @param pickaxe it was broken with a pickaxe by someone who gets drops
 * @param silkTouch the tool takes the block whole
 * @param fortune the tool's level of Fortune
 */
public record GlassBreak(boolean placed, boolean pickaxe, boolean silkTouch, int fortune) {

  /** How much Skyglass it gives. */
  public int skyglass(GearConfig.Glass glass, RandomGenerator random) {
    if (placed || !pickaxe || silkTouch) {
      return 0;
    }
    var amount = glass.least() + random.nextInt(glass.most() - glass.least() + 1);
    return amount + random.nextInt(fortune * glass.perFortune() + 1);
  }
}
