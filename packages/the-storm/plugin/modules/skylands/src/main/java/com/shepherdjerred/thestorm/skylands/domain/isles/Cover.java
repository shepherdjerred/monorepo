package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.BAMBOO_JUNGLE;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.CHERRY_GROVE;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.DARK_FOREST;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.FLOWER_FOREST;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.ICE_SPIKES;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.MEADOW;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.PALE_GARDEN;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.PLAINS;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.SAVANNA;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.SUNFLOWER_PLAINS;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.SWAMP;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.WINDSWEPT_FOREST;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.WINDSWEPT_HILLS;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.WINDSWEPT_SAVANNA;

import java.util.List;
import java.util.stream.IntStream;
import java.util.stream.Stream;

/** Plants, snow and everything else that lies on natural ground. */
final class Cover {
  private static final Block SHORT_GRASS = Block.of("short_grass");
  private static final Block FERN = Block.of("fern");
  private static final Block DEAD_BUSH = Block.of("dead_bush");
  private static final Block LILY_PAD = Block.of("lily_pad");
  private static final Block SEAGRASS = Block.of("seagrass");
  private static final Block SUGAR_CANE = Block.of("sugar_cane");
  private static final Block CACTUS = Block.of("cactus");
  private static final Block PUMPKIN = Block.of("pumpkin");
  private static final Block MELON = Block.of("melon");
  private static final Block BLUE_ORCHID = Block.of("blue_orchid");
  private static final Block BROWN_MUSHROOM = Block.of("brown_mushroom");
  private static final Block RED_MUSHROOM = Block.of("red_mushroom");
  private static final Block PALE_CARPET = Block.of("pale_moss_carpet");
  private static final Block EYEBLOSSOM = Block.of("closed_eyeblossom");
  private static final List<Block> SNOW = numbered("snow[layers=%d]", 4);
  private static final List<Block> BERRIES = numbered("sweet_berry_bush[age=%d]", 3);
  private static final List<List<Block>> PETALS =
      Stream.of("north", "east", "south", "west")
          .map(side -> numbered("pink_petals[facing=" + side + ",flower_amount=%d]", 4))
          .toList();
  private static final Block BAMBOO_BARE = Block.of("bamboo[age=1,leaves=none,stage=0]");
  private static final Block BAMBOO_SMALL = Block.of("bamboo[age=1,leaves=small,stage=0]");
  private static final Block BAMBOO_LARGE = Block.of("bamboo[age=1,leaves=large,stage=0]");
  private static final Tall TALL_GRASS = Tall.of("tall_grass");
  private static final Tall LARGE_FERN = Tall.of("large_fern");
  private static final Tall SUNFLOWER = Tall.of("sunflower");
  private static final Tall ROSE_BUSH = Tall.of("rose_bush");
  private static final Tall PEONY = Tall.of("peony");
  private static final List<Block> MANY_FLOWERS =
      blocks(
          "dandelion",
          "poppy",
          "allium",
          "azure_bluet",
          "red_tulip",
          "orange_tulip",
          "white_tulip",
          "pink_tulip",
          "oxeye_daisy",
          "cornflower",
          "lily_of_the_valley");
  private static final List<Block> MEADOW_FLOWERS =
      blocks("allium", "azure_bluet", "cornflower", "oxeye_daisy", "dandelion", "poppy");
  private static final List<Block> FEW_FLOWERS =
      blocks("dandelion", "poppy", "oxeye_daisy", "cornflower");

  private final Noise noise;
  private final Villages villages;

  Cover(Noise noise, Villages villages) {
    this.noise = noise;
    this.villages = villages;
  }

  private static List<Block> blocks(String... names) {
    return Stream.of(names).map(Block::of).toList();
  }

  /** One state for each number from 1. */
  private static List<Block> numbered(String state, int count) {
    return IntStream.rangeClosed(1, count)
        .mapToObj(k -> Block.of(state.replace("%d", Integer.toString(k))))
        .toList();
  }

  /** A plant two blocks high. */
  private record Tall(Block lower, Block upper) {
    static Tall of(String name) {
      return new Tall(Block.of(name + "[half=lower]"), Block.of(name + "[half=upper]"));
    }
  }

  void grow(Patch patch) {
    for (var dz = 0; dz < 16; dz++) {
      for (var dx = 0; dx < 16; dx++) {
        var s = patch.at(dx, dz);
        if (s == null) continue;
        var ground = patch.chunk.get(patch.x(dx), s.top(), patch.z(dz));
        if (ground != null) new Column(patch, s, new Spot(dx, s.top() + 1, dz), ground).grow();
      }
    }
  }

  /** One column of ground and the dice rolled for it. */
  private final class Column {
    private final Patch patch;
    private final BlockChunk c;
    private final Span s;
    private final IsleBiome biome;
    private final Block ground;
    private final int dx;
    private final int dz;
    private final int x;
    private final int y;
    private final int z;
    private final double u;
    private final double v;
    private final double clump;
    private final boolean soil;
    private final boolean sandy;

    Column(Patch patch, Span s, Spot at, Block ground) {
      this.patch = patch;
      this.s = s;
      this.ground = ground;
      c = patch.chunk;
      dx = at.x();
      dz = at.z();
      x = patch.x(dx);
      y = at.y();
      z = patch.z(dz);
      biome = patch.skin(s, dx, dz);
      u = noise.unit(x, 7, z, 300);
      v = noise.unit(x, 8, z, 300);
      clump = noise.at(x / 9.0, z / 9.0, 301);
      soil = ground.turf();
      sandy = ground == Soil.SAND || ground == Soil.RED_SAND;
    }

    void grow() {
      if (s.wet()) {
        if (!s.island().lava) water();
        return;
      }
      if (!c.open(x, y, z)) return;
      if ((soil || sandy) && u < .5 && s.hold() == 0 && shore()) {
        stalk(SUGAR_CANE, 2 + (int) (v * 2.4));
      } else if (biome.snowy() && (soil || ground == Soil.SNOW || slope() < 5)) {
        // An ice spike may stand here; it wants bare snow.
        var spike = biome == ICE_SPIKES && u < .0022 && s.r() < .86 && s.hold() == 0;
        if (!spike) set(SNOW.get((int) Math.max(0, clump * 3)));
      } else {
        plant();
      }
    }

    private void water() {
      if (biome == SWAMP && u < .12 && c.open(x, s.water() + 1, z)) {
        c.set(x, s.water() + 1, z, LILY_PAD);
      } else if (s.water() - s.top() > 1 && u < .3 && !biome.snowy()) {
        set(SEAGRASS);
      }
    }

    private void plant() {
      var family = biome.family();
      if (family == null) {
        if (ground == Soil.MYCELIUM && u < .03) mushroom();
      } else if (family == Family.RUINS && !savanna()) {
        dry();
      } else if (soil) {
        plant(family);
      }
    }

    private void plant(Family family) {
      switch (family) {
        case TEMPERATE -> {
          if (biome == DARK_FOREST) shade();
          else meadow();
        }
        case GROWTH -> {
          if (biome.boggy()) bog();
          else jungle();
        }
        case FROST -> taiga();
        case RUINS -> {
          if (u < .42) either(v < .25, TALL_GRASS, SHORT_GRASS);
        }
        case STORM -> storm();
      }
    }

    private boolean savanna() {
      return biome == SAVANNA || biome == WINDSWEPT_SAVANNA;
    }

    private void shade() {
      if (u < .1) set(SHORT_GRASS);
      else if (u < .13) tall(v < .5 ? ROSE_BUSH : PEONY);
    }

    private void bog() {
      if (u < .12) set(biome == SWAMP && v < .2 ? BLUE_ORCHID : SHORT_GRASS);
      else if (u < .13) set(DEAD_BUSH);
    }

    private void storm() {
      if (biome == PALE_GARDEN) pale();
      else if (biome == WINDSWEPT_HILLS || biome == WINDSWEPT_FOREST) meadow();
      else if (u < .06) set(SHORT_GRASS);
    }

    private void meadow() {
      var flowers = flowers();
      if (biome == SUNFLOWER_PLAINS && clump > .1 && u < .14) {
        tall(SUNFLOWER);
      } else if (biome == CHERRY_GROVE && clump > -.1 && u < .3) {
        set(PETALS.get((int) (v * 4)).get((int) (v * 40 % 4)));
      } else if (biome == PLAINS && wild() && u > .9985 && flat()) {
        set(PUMPKIN);
      } else if (u < flowers) {
        set(flower(noise.at(x / 18.0, z / 18.0, 302)));
      } else if (u < flowers + (grassy() ? .34 : .14)) {
        either(v < .1, TALL_GRASS, SHORT_GRASS);
      }
    }

    private double flowers() {
      return switch (biome) {
        case FLOWER_FOREST -> .24;
        case MEADOW -> .12;
        case PLAINS -> .03;
        default -> .015;
      };
    }

    private boolean grassy() {
      return biome == PLAINS || biome == MEADOW || biome == SUNFLOWER_PLAINS;
    }

    /** Neighbouring flowers are mostly of one sort. */
    private Block flower(double where) {
      var all =
          biome == FLOWER_FOREST ? MANY_FLOWERS : biome == MEADOW ? MEADOW_FLOWERS : FEW_FLOWERS;
      var pick = (int) ((where * .5 + .5) * all.size() + (v - .5) * 1.6);
      return all.get(Math.clamp(pick, 0, all.size() - 1));
    }

    private void jungle() {
      if (wild() && flat() && u < .0016) {
        set(MELON);
      } else if (biome == BAMBOO_JUNGLE
          && clump > -.35
          && u < .2
          && wild()
          && !villages.near(x, z, 40)) {
        bamboo(5 + (int) (v * 9));
      } else if (u < .34) {
        either(v < .2, LARGE_FERN, v < .55 ? FERN : SHORT_GRASS);
      }
    }

    private void bamboo(int height) {
      for (var k = 0; k < height; k++) {
        var left = height - k;
        c.set(x, y + k, z, left <= 2 ? BAMBOO_LARGE : left == 3 ? BAMBOO_SMALL : BAMBOO_BARE);
      }
    }

    private void taiga() {
      if (clump > .35 && u < .12) set(BERRIES.get((int) (v * 3)));
      else if (ground == Soil.PODZOL && u > .97) mushroom();
      else if (u < .26) either(v < .2, LARGE_FERN, FERN);
    }

    private void dry() {
      if (ground == Soil.GRASS && u < .12) set(SHORT_GRASS);
      else if (sandy && u < .004 && wild() && level()) stalk(CACTUS, 1 + (int) (v * 3));
      else if ((sandy || soil) && u > .985) set(DEAD_BUSH);
    }

    private void pale() {
      if (ground == Soil.PALE_MOSS && u < .3) set(PALE_CARPET);
      else if (u > .985) set(EYEBLOSSOM);
      else if (u < .05) set(SHORT_GRASS);
    }

    // ---- helpers -----------------------------------------------------------------------------

    private void set(Block block) {
      c.set(x, y, z, block);
    }

    private void mushroom() {
      set(v < .5 ? BROWN_MUSHROOM : RED_MUSHROOM);
    }

    private void stalk(Block block, int height) {
      for (var k = 0; k < height; k++) c.set(x, y + k, z, block);
    }

    private void either(boolean high, Tall tall, Block low) {
      if (high) tall(tall);
      else set(low);
    }

    private void tall(Tall plant) {
      if (!c.open(x, y + 1, z)) return;
      c.set(x, y, z, plant.lower());
      c.set(x, y + 1, z, plant.upper());
    }

    private int slope() {
      return patch.slope(s, dx, dz);
    }

    private boolean flat() {
      return slope() < 4;
    }

    /** Not on ground that a structure keeps tidy. */
    private boolean wild() {
      return s.hold() < .95;
    }

    /** Right beside open water that is level with the ground. */
    private boolean shore() {
      if (s.top() != (int) Math.round(s.island().y + 1)) return false;
      for (var k = 0; k < 4; k++) {
        var o = patch.at(dx + Turn.dx(k), dz + Turn.dz(k));
        if (o != null && o.wet() && o.water() == s.top() && waters(o.island())) return true;
      }
      return false;
    }

    private static boolean waters(Island i) {
      return !i.lava && !i.biomes.getFirst().snowy();
    }

    /** Nothing beside it stands higher, so a cactus can. */
    private boolean level() {
      for (var k = 0; k < 4; k++) {
        var o = patch.at(dx + Turn.dx(k), dz + Turn.dz(k));
        if (o == null || o.top() > s.top()) return false;
      }
      return true;
    }
  }
}
