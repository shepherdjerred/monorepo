package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.stream.Collectors;

/** Builds chunks all over the map and looks at their blocks. */
final class ChunkCheck {
  /** Chunks from the middle of the map to its edge, and between two that are looked at. */
  private static final int EDGE = 180;

  private static final int STEP = 9;

  private static final Set<String> LIQUID = Set.of("water", "lava");
  private static final Set<String> LOOSE = Set.of("sand", "red_sand", "gravel");

  /** What everybody needs must be somewhere. */
  private static final List<String> NEEDED =
      List.of(
          "coal_ore",
          "copper_ore",
          "iron_ore",
          "gold_ore",
          "redstone_ore",
          "lapis_ore",
          "diamond_ore",
          "emerald_ore",
          "light_blue_stained_glass",
          "water",
          "lava",
          "sand",
          "red_sand",
          "gravel",
          "clay",
          "snow_block",
          "ice",
          "packed_ice",
          "terracotta",
          "moss_block",
          "mud",
          "sugar_cane",
          "cactus",
          "sweet_berry_bush",
          "melon",
          "pumpkin",
          "brown_mushroom",
          "red_mushroom",
          "bamboo",
          "lily_pad",
          "dirt",
          "podzol",
          "mycelium",
          "calcite",
          "sandstone",
          "pale_moss_block");

  private final Isles isles;
  private final Report out = new Report();

  private ChunkCheck(Isles isles) {
    this.isles = isles;
  }

  /**
   * @param again the same world, read a second time
   */
  static Report run(Isles isles, Isles again) {
    var check = new ChunkCheck(isles);
    var picks = check.picks();
    check.look(picks);
    check.order(picks, again);
    return check.out;
  }

  private record Pick(int x, int z) {}

  /** Chunks with ground in the middle. */
  private List<Pick> picks() {
    var picks = new ArrayList<Pick>();
    for (var x = -EDGE; x < EDGE; x += STEP) {
      for (var z = -EDGE; z < EDGE; z += STEP) {
        if (isles.ground().highest(x * 16 + 8, z * 16 + 8) != null) picks.add(new Pick(x, z));
      }
    }
    return picks;
  }

  private static final class Tally {
    private final Map<String, Long> blocks = new TreeMap<>();
    private final Map<String, Long> trees = new TreeMap<>();
    private long leaks;
    private long loose;
    private long shallow;

    private void add(Tally other) {
      other.blocks.forEach((k, v) -> blocks.merge(k, v, Long::sum));
      other.trees.forEach((k, v) -> trees.merge(k, v, Long::sum));
      leaks += other.leaks;
      loose += other.loose;
      shallow += other.shallow;
    }
  }

  private void look(List<Pick> picks) {
    var all = new Tally();
    picks.parallelStream().map(this::tally).forEachOrdered(all::add);
    out.fact(picks.size() + " chunks looked at");
    out.none("liquids that leak", all.leaks);
    out.none("loose blocks over a hole", all.loose);
    out.none("diamonds near the surface", all.shallow);
    for (var k : NEEDED) {
      var n = all.blocks.getOrDefault(k, 0L) + all.blocks.getOrDefault("deepslate_" + k, 0L);
      out.fact(k + " " + n);
      out.require(n > 0, "No " + k + " anywhere");
    }
    out.fact(
        "trees: "
            + all.trees.entrySet().stream()
                .map(e -> e.getKey() + " " + e.getValue())
                .collect(Collectors.joining(", ")));
  }

  private Tally tally(Pick p) {
    var tally = new Tally();
    var c = isles.chunk(p.x(), p.z());
    c.each((x, y, z, b) -> {
      tally.blocks.merge(b.name(), 1L, Long::sum);
      if (LIQUID.contains(b.name()) && leaks(c, x, y, z)) tally.leaks++;
      if (LOOSE.contains(b.name()) && c.open(x, y - 1, z)) tally.loose++;
      if (b.name().contains("diamond_ore") && shallow(x, y, z)) tally.shallow++;
    });
    for (var t : isles.trees(p.x(), p.z())) tally.trees.merge(t.type(), 1L, Long::sum);
    return tally;
  }

  private static boolean leaks(BlockChunk c, int x, int y, int z) {
    for (var k = 0; k < 4; k++) if (c.open(x + Turn.dx(k), y, z + Turn.dz(k))) return true;
    return c.open(x, y - 1, z);
  }

  private boolean shallow(int x, int y, int z) {
    return isles.ground().column(x, z).stream()
        .filter(s -> s.bottom() <= y && s.top() >= y)
        .allMatch(s -> s.top() - y < 29);
  }

  /** The same chunks in the opposite order, from a fresh world, must match block for block. */
  private void order(List<Pick> picks, Isles again) {
    var differ = 0;
    for (var k = picks.size() - 1; k >= 0; k -= 3) {
      var p = picks.get(k);
      var same =
          again.chunk(p.x(), p.z()).equals(isles.chunk(p.x(), p.z()))
              && again.trees(p.x(), p.z()).equals(isles.trees(p.x(), p.z()));
      if (!same) differ++;
    }
    out.none("chunks that depend on the order they are made in", differ);
  }
}
