package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.Lcg48;
import java.util.List;

/** Scatters veins through the rock. */
final class Ores {
  /**
   * @param ore what it is made of, in stone and in deepslate
   * @param rate veins per 4,096 blocks of rock that qualify
   * @param size most blocks in one vein
   * @param where how deep it lies
   */
  private record Vein(Ore ore, double rate, int size, Where where) {}

  /**
   * @param loose falls, so it needs rock right below it
   */
  private record Ore(Block stone, Block deepslate, boolean loose) {}

  /**
   * @param depth least distance below the surface
   * @param under most distance above the underside, or 0 for anywhere
   * @param peak least height of the ground above the island's middle, or 0 for any
   */
  private record Where(int depth, int under, int peak) {}

  private static final List<Vein> VEINS =
      List.of(
          new Vein(plain("gravel", true), .4, 30, new Where(12, 0, 0)),
          new Vein(plain("dirt", false), .3, 26, new Where(16, 0, 0)),
          new Vein(ore("coal_ore"), 1.9, 13, new Where(4, 0, 0)),
          new Vein(ore("copper_ore"), 1.5, 11, new Where(4, 0, 0)),
          new Vein(ore("iron_ore"), 2.0, 8, new Where(4, 0, 0)),
          new Vein(ore("gold_ore"), .75, 7, new Where(14, 0, 0)),
          new Vein(ore("redstone_ore"), 1.1, 8, new Where(20, 0, 0)),
          new Vein(ore("lapis_ore"), .65, 6, new Where(14, 0, 0)),
          new Vein(ore("diamond_ore"), .62, 5, new Where(30, 0, 0)),
          new Vein(plain("light_blue_stained_glass", false), .55, 9, new Where(3, 12, 0)),
          new Vein(ore("emerald_ore"), 1.1, 3, new Where(5, 0, 26)));

  private final Noise noise;

  Ores(Noise noise) {
    this.noise = noise;
  }

  private static Ore plain(String name, boolean loose) {
    return new Ore(Block.of(name), Block.of(name), loose);
  }

  private static Ore ore(String name) {
    return new Ore(Block.of(name), Block.of("deepslate_" + name), false);
  }

  void scatter(Patch patch) {
    Island island = null;
    var volume = 0;
    for (var k = 0; k < BlockChunk.LAYER; k++) {
      var s = patch.at(k % 16, k / 16);
      if (s == null) continue;
      if (island == null) island = s.island();
      volume += s.top() - s.bottom();
    }
    if (island == null || volume == 0) return;
    var cx = patch.chunk.x0() >> 4;
    var cz = patch.chunk.z0() >> 4;
    for (var v = 0; v < VEINS.size(); v++) {
      var vein = VEINS.get(v);
      var random = new Lcg48(noise.hash(cx, island.id, cz, 200 + v));
      var tries = vein.rate() * volume / 4096;
      var count = (int) tries + (random.nextDouble() < tries % 1 ? 1 : 0);
      for (var t = 0; t < count; t++) start(patch, vein, random);
    }
  }

  private static void start(Patch patch, Vein vein, Lcg48 random) {
    var k = random.nextInt(BlockChunk.LAYER);
    var s = patch.at(k % 16, k / 16);
    if (s == null) return;
    var y = s.bottom() + random.nextInt(s.top() - s.bottom() + 1);
    var peak = vein.where().peak();
    if (peak > 0 && s.top() < s.island().y + peak) return;
    wander(patch, vein, random, new Spot(k % 16, y, k / 16));
  }

  /** Steps from block to block until the vein is spent or leaves the chunk. */
  private static void wander(Patch patch, Vein vein, Lcg48 random, Spot from) {
    var at = from;
    for (var q = 0; q < vein.size(); q++) {
      var column = inside(at) ? patch.at(at.x(), at.z()) : null;
      if (column == null) return;
      if (fits(vein.where(), column, at.y())) place(patch, vein.ore(), at);
      at = step(at, random.nextInt(6));
    }
  }

  private static boolean inside(Spot at) {
    return (at.x() | at.z()) >> 4 == 0 && at.y() >= BlockChunk.LOW && at.y() < BlockChunk.HIGH;
  }

  private static boolean fits(Where where, Span column, int y) {
    return column.top() - y >= where.depth()
        && (where.under() == 0 || y - column.bottom() < where.under());
  }

  private static void place(Patch patch, Ore ore, Spot at) {
    var x = patch.x(at.x());
    var z = patch.z(at.z());
    var old = patch.chunk.get(x, at.y(), z);
    if (old == null || !old.rock()) return;
    var below = patch.chunk.get(x, at.y() - 1, z);
    if (ore.loose() && (below == null || !below.rock())) return;
    patch.chunk.set(x, at.y(), z, old.deep() ? ore.deepslate() : ore.stone());
  }

  private static Spot step(Spot at, int way) {
    return switch (way) {
      case 0 -> new Spot(at.x() + 1, at.y(), at.z());
      case 1 -> new Spot(at.x() - 1, at.y(), at.z());
      case 2 -> new Spot(at.x(), at.y() + 1, at.z());
      case 3 -> new Spot(at.x(), at.y() - 1, at.z());
      case 4 -> new Spot(at.x(), at.y(), at.z() + 1);
      default -> new Spot(at.x(), at.y(), at.z() - 1);
    };
  }
}
