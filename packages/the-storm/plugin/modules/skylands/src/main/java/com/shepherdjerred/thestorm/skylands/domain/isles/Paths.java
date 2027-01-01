package com.shepherdjerred.thestorm.skylands.domain.isles;

/** Worn paths from every door to the square. They follow the ground and bridge any water. */
final class Paths {
  private static final Block PATH = Block.of("dirt_path");
  private static final Block PLANKS = Block.of("spruce_planks");
  private static final Block SANDSTONE = Block.of("smooth_sandstone");
  private static final Block RED_SANDSTONE = Block.of("smooth_red_sandstone");
  private static final Block COBBLESTONE = Block.of("cobblestone");
  private static final Block PACKED_MUD = Block.of("packed_mud");

  private final Ground ground;
  private final Villages villages;

  Paths(Ground ground, Villages villages) {
    this.ground = ground;
    this.villages = villages;
  }

  void draw(BlockChunk c) {
    for (var v : villages.all()) {
      if (!v.reaches(c.x0() + 8, c.z0() + 8, 8)) continue;
      for (var k = 0; k < BlockChunk.LAYER; k++) {
        var x = c.x0() + k % 16;
        var z = c.z0() + k / 16;
        var s = villages.path(x, z) ? ground.span(v.site().host(), x, z) : null;
        if (s != null && s.wet()) bridge(c, s, x, z);
        else if (s != null) pave(c, s, x, z);
      }
    }
  }

  private static void bridge(BlockChunk c, Span s, int x, int z) {
    c.set(x, s.water(), z, PLANKS);
    c.set(x, s.water() + 1, z, null);
  }

  private void pave(BlockChunk c, Span s, int x, int z) {
    var y = s.top();
    var under = c.get(x, y, z);
    if (under == null) return;
    for (var top = villages.tread(ground, s, x, z); y < top; ) c.set(x, ++y, z, Soil.DIRT);
    for (var up = 1; up < 16; up++) {
      var b = c.get(x, y + up, z);
      if (b == null || b.rock()) break;
      c.set(x, y + up, z, null);
    }
    c.set(x, y, z, paving(under));
  }

  private static Block paving(Block under) {
    if (under == Soil.SAND) return SANDSTONE;
    if (under.state().startsWith("red_sand")) return RED_SANDSTONE;
    if (under.rock() || under == Soil.CALCITE) return COBBLESTONE;
    return under == Soil.MUD ? PACKED_MUD : PATH;
  }
}
