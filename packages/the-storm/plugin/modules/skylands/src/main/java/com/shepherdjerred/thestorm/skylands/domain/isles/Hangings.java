package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;

import com.shepherdjerred.thestorm.skylands.domain.Lcg48;

/**
 * Roots, icicles and stone teeth under the islands. They come in clumps, thick at the top and bent
 * or broken toward the tip.
 */
final class Hangings {
  private static final Block ROOTS = Block.of("muddy_mangrove_roots[axis=y]");
  private static final Block BASALT = Block.of("basalt[axis=y]");
  private static final Block VINE_RIPE = Block.of("cave_vines[age=25,berries=true]");
  private static final Block VINE_BARE = Block.of("cave_vines[age=25,berries=false]");
  private static final Block STEM_RIPE = Block.of("cave_vines_plant[berries=true]");
  private static final Block STEM_BARE = Block.of("cave_vines_plant[berries=false]");

  private final Ground ground;

  Hangings(Ground ground) {
    this.ground = ground;
  }

  /** What hangs from one island. */
  private record Style(boolean roots, int area, int clump, int length) {
    static Style of(Family family) {
      return switch (family) {
        case GROWTH -> new Style(true, 1100, 4, 9);
        case FROST -> new Style(false, 950, 3, 8);
        default -> new Style(false, 900, 3, 8);
      };
    }
  }

  void draw(BlockChunk c, Island i) {
    if (i.outside(c, 8)) return;
    var style = Style.of(i.family);
    var count = (int) Math.ceil(Math.PI * i.r * i.r / i.elong / style.area());
    var dice = new Lcg48(i.seed ^ 0x5eed);
    for (var k = 0; k < count; k++) {
      var angle = dice.nextDouble() * Math.PI * 2;
      var far = Math.sqrt(dice.nextDouble()) * i.r;
      var seed = dice.nextLong();
      var x = fl(i.x + Math.cos(angle) * far);
      var z = fl(i.z + Math.sin(angle) * far);
      if (close(x - c.x0()) && close(z - c.z0())) clump(c, i, new Clump(style, x, z, seed));
    }
  }

  private static boolean close(int offset) {
    return offset >= -16 && offset <= 31;
  }

  private record Clump(Style style, int x, int z, long seed) {}

  private void clump(BlockChunk c, Island i, Clump at) {
    var style = at.style();
    var dice = new Lcg48(at.seed());
    var count = 2 + dice.nextInt(style.clump());
    for (var k = 0; k < count; k++) {
      var x = at.x() + dice.nextInt(9) - 4;
      var z = at.z() + dice.nextInt(9) - 4;
      var length = (k == 0 ? 9 : 4) + dice.nextInt(style.length());
      var own = new Lcg48(dice.nextLong());
      var s = ground.span(i, x, z);
      if (s == null || s.r() > .93 || s.bottom() < -40 || s.hold() > 0) continue;
      var top = new Spot(x, s.bottom(), z);
      if (style.roots()) {
        root(c, top, length, own);
      } else {
        var wide = 1.2 + length * .07 + own.nextDouble() * .5;
        tooth(c, top, length, new Thickness(wide, stone(i.family)));
      }
    }
  }

  private static Block stone(Family family) {
    return switch (family) {
      case FROST -> Soil.PACKED_ICE;
      case STORM -> BASALT;
      default -> Soil.STONE;
    };
  }

  private static void root(BlockChunk c, Spot top, int length, Lcg48 dice) {
    var x = top.x();
    var z = top.z();
    var lean = dice.nextInt(4);
    for (var t = -1; t <= length; t++) {
      var y = top.y() - t;
      if (t > 1 && dice.nextInt(3) == 0) {
        var way = dice.nextInt(4) == 0 ? dice.nextInt(4) : lean;
        c.fill(x, y, z, ROOTS);
        x += Turn.dx(way);
        z += Turn.dz(way);
      }
      c.fill(x, y, z, dice.nextInt(6) == 0 ? Soil.MOSS : ROOTS);
      if (t < length / 3) c.fill(x + 1, y, z, ROOTS);
      if (t < length / 3 && t < 2) {
        c.fill(x - 1, y, z, ROOTS);
        c.fill(x, y, z + 1, ROOTS);
      }
    }
    vine(c, new Spot(x, top.y() - length, z), dice);
  }

  private static void vine(BlockChunk c, Spot tip, Lcg48 dice) {
    var length = dice.nextInt(6);
    for (var t = 1; t <= length; t++) {
      var end = t == length;
      var ripe = dice.nextInt(end ? 3 : 8) == 0;
      var block = end ? ripe ? VINE_RIPE : VINE_BARE : ripe ? STEM_RIPE : STEM_BARE;
      c.fill(tip.x(), tip.y() - t, tip.z(), block);
    }
  }

  private static void tooth(BlockChunk c, Spot top, int length, Thickness wide) {
    for (var t = -1; t <= length; t++) {
      var q = wide.at(t, length);
      for (var k = 0; k < 25; k++) {
        var dx = k % 5 - 2;
        var dz = k / 5 - 2;
        if (dx * dx + dz * dz <= q * q) {
          c.fill(top.x() + dx, top.y() - t, top.z() + dz, wide.block());
        }
      }
    }
  }

  private record Thickness(double most, Block block) {
    double at(int t, int length) {
      return most * (1 - Math.max(0, t) / (length + 1.0));
    }
  }
}
