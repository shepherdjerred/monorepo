package com.shepherdjerred.thestorm.skylands.domain.isles;

/** What the bridges are built of. */
final class BridgeStone {
  static final String BRICK = "stone_bricks";
  static final String STRIPE = "cut_sandstone";
  static final String CAP = "smooth_sandstone_slab[type=bottom]";

  private final Noise noise;

  BridgeStone(Noise noise) {
    this.noise = noise;
  }

  String wall(int x, int y, int z) {
    var v = noise.at(x / 4.0, y / 3.0, z / 4.0, 88);
    if (Math.floorMod(y, 6) == 0) return STRIPE;
    if (v > .55) return "chiseled_sandstone";
    return v < -.35 ? "sandstone" : "smooth_sandstone";
  }

  String trim(int x, int y, int z) {
    return noise.at(x / 5.0, y / 5.0, z / 5.0, 89) > .5 ? "mossy_stone_bricks" : BRICK;
  }

  String core(int x, int y, int z) {
    var v = noise.at(x / 2.0, y / 2.0, z / 2.0, 90);
    if (v > .2) return "cobblestone";
    return v < -.4 ? "andesite" : "sandstone";
  }

  /**
   * @param aside distance from the middle of the road
   */
  String pave(int x, int z, double aside) {
    return Math.abs(aside) < 1 ? STRIPE : RoadPainter.pave(noise, x, z).state();
  }

  /**
   * @param away distance from the middle of a pier
   */
  String plaza(int x, int z, double away) {
    var ring = Math.abs(away - 5.5) < .55 || away < 1.5;
    return ring ? STRIPE : RoadPainter.pave(noise, x, z).state();
  }

  /** The floating rock that a pier is rooted in. */
  String rock(Spot at, int top, int high, boolean green) {
    var y = at.y();
    var v = noise.at(at.x() / 6.0, y / 5.0, at.z() / 6.0, 14);
    if (y > high - 3 && green) return "dirt";
    if (v > .45) return "andesite";
    return y < top - 7 ? "deepslate[axis=y]" : "stone";
  }
}
