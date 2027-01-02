package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.sim.SimBattle;
import com.shepherdjerred.thestorm.war.domain.Gear;

/** The server's gear as numbers: what {@code WarKits} hands out adds up to these. */
final class Armory {

  static final int ARROWS = 64;

  private static final double SWORD = 1.6;

  private Armory() {}

  private static SimBattle.Blade sword(double damage) {
    return new SimBattle.Blade(damage, SWORD);
  }

  static SimBattle.Arms arms(Gear gear) {
    return switch (gear) {
      case NONE, MIXED -> SimBattle.Arms.NOTHING;
      case LEATHER -> new SimBattle.Arms(7, 0, sword(4), 2);
      case COPPER -> new SimBattle.Arms(10, 0, sword(5), 5);
      case IRON -> new SimBattle.Arms(15, 0, sword(6), 6);
      case DIAMOND -> new SimBattle.Arms(20, 6, sword(7), 8);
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
    return new SimBattle.Arms(armor, toughness, arms.blade(), arms.tools());
  }
}
