package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.sim.SimBattle;
import com.shepherdjerred.thestorm.war.domain.Gear;

/** The server's gear as numbers: what {@code WarKits} hands out adds up to these. */
final class Armory {

  static final int ARROWS = 64;

  private static final double SWORD = 1.6;

  private Armory() {}

  static SimBattle.Arms arms(Gear gear) {
    return switch (gear) {
      case NONE, MIXED -> SimBattle.Arms.NOTHING;
      case LEATHER -> new SimBattle.Arms(7, 0, 4, SWORD);
      case COPPER -> new SimBattle.Arms(10, 0, 5, SWORD);
      case IRON -> new SimBattle.Arms(15, 0, 6, SWORD);
      case DIAMOND -> new SimBattle.Arms(20, 6, 7, SWORD);
    };
  }

  /** What a sapper has: {@code gear}, but for a leather chestplate. */
  static SimBattle.Arms sapper(Gear gear) {
    var arms = arms(gear);
    var armor =
        switch (gear) {
          case NONE, MIXED -> 3;
          case LEATHER -> 7;
          case COPPER -> 9;
          case IRON -> 12;
          case DIAMOND -> 15;
        };
    var toughness = gear == Gear.DIAMOND ? 4 : 0;
    return new SimBattle.Arms(armor, toughness, arms.damage(), arms.swingsPerSecond());
  }
}
