package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.BADLANDS;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.GROVE;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.ICE_SPIKES;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.MANGROVE_SWAMP;
import static com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome.WOODED_BADLANDS;

import java.util.List;
import java.util.stream.Stream;
import org.jspecify.annotations.Nullable;

/**
 * The surface layers of one column.
 *
 * @param cliff how far past walkable the slope is, 0 when it is not
 * @param patch wide noise that mixes the ground, -1..1
 * @param fine the same, finer
 */
record Soil(IsleBiome biome, int cliff, double patch, double fine) {
  static final Block GRASS = Block.of("grass_block");
  static final Block SNOWY_GRASS = Block.of("grass_block[snowy=true]");
  static final Block DIRT = Block.of("dirt");
  static final Block COARSE = Block.of("coarse_dirt");
  static final Block PODZOL = Block.of("podzol");
  static final Block MYCELIUM = Block.of("mycelium");
  static final Block MOSS = Block.of("moss_block");
  static final Block PALE_MOSS = Block.of("pale_moss_block");
  static final Block MUD = Block.of("mud");
  static final Block SAND = Block.of("sand");
  static final Block RED_SAND = Block.of("red_sand");
  static final Block SANDSTONE = Block.of("sandstone");
  static final Block GRAVEL = Block.of("gravel");
  static final Block CLAY = Block.of("clay");
  static final Block STONE = Block.of("stone");
  static final Block CALCITE = Block.of("calcite");
  static final Block SNOW = Block.of("snow_block");
  static final Block PACKED_ICE = Block.of("packed_ice");
  private static final Block MOSSY = Block.of("mossy_cobblestone");
  private static final List<Block> BANDS =
      Stream.of(
              "terracotta",
              "orange_terracotta",
              "terracotta",
              "yellow_terracotta",
              "terracotta",
              "brown_terracotta",
              "red_terracotta",
              "terracotta",
              "orange_terracotta",
              "white_terracotta",
              "light_gray_terracotta",
              "terracotta",
              "orange_terracotta",
              "red_terracotta",
              "terracotta",
              "brown_terracotta",
              "yellow_terracotta")
          .map(Block::of)
          .toList();

  /**
   * Just over the limit a slope is still green in broad patches; anything steeper is bare. No
   * single stray blocks.
   */
  boolean steep() {
    return cliff > 0 && !(cliff <= 3 && patch > -.15 + cliff * .17);
  }

  /** The bed of a lake or stream, or null once the rock begins. */
  @Nullable Block bed(int depth) {
    if (depth > 3) return null;
    if (biome == MANGROVE_SWAMP) return MUD;
    if (patch > .35) return CLAY;
    if (patch < -.4) return GRAVEL;
    return fine > .1 || biome.family() == Family.RUINS ? SAND : DIRT;
  }

  /** The block some way below dry ground, or null once the rock begins. */
  @Nullable Block at(int depth, int y) {
    return switch (biome) {
      case BADLANDS, WOODED_BADLANDS -> badlands(depth, y);
      case DESERT -> desert(depth);
      case STONY_PEAKS -> peaks(depth);
      case WINDSWEPT_GRAVELLY_HILLS -> gravelly(depth);
      case SNOWY_PLAINS, GROVE, ICE_SPIKES, SNOWY_TAIGA -> steep() ? icy(depth) : snowy(depth);
      default -> steep() ? mossy(depth) : green(depth);
    };
  }

  private @Nullable Block badlands(int depth, int y) {
    if (!steep() && depth == 0) {
      if (biome != WOODED_BADLANDS || patch <= -.35) return RED_SAND;
      return patch > .25 ? GRASS : COARSE;
    }
    if (!steep() && depth < 2) return biome == BADLANDS ? RED_SAND : DIRT;
    return depth < 22 ? BANDS.get(Math.floorMod(y + (int) (patch * 1.6), BANDS.size())) : null;
  }

  private @Nullable Block desert(int depth) {
    if (steep()) return depth < 9 ? SANDSTONE : null;
    if (depth < 4) return SAND;
    return depth < 10 ? SANDSTONE : null;
  }

  private @Nullable Block peaks(int depth) {
    if (depth < 3 && patch > .28 && patch < .5) return CALCITE;
    return depth == 0 && !steep() && fine > .55 ? GRAVEL : null;
  }

  private @Nullable Block gravelly(int depth) {
    if (steep() || depth >= 3 || patch > .2) return null;
    return patch < -.45 && depth == 0 ? GRASS : GRAVEL;
  }

  private @Nullable Block icy(int depth) {
    if (depth == 0 && cliff < 6 && patch > -.25) return SNOW;
    return depth < 2 && patch > .6 ? PACKED_ICE : null;
  }

  private @Nullable Block snowy(int depth) {
    if (biome == ICE_SPIKES || (biome == GROVE && patch > 0)) {
      if (depth < 3) return SNOW;
      return depth < 5 ? DIRT : null;
    }
    if (depth == 0) return SNOWY_GRASS;
    return depth < 4 ? DIRT : null;
  }

  private @Nullable Block mossy(int depth) {
    return depth == 0 && cliff < 5 && patch < -.55 ? MOSSY : null;
  }

  private @Nullable Block green(int depth) {
    if (depth > 3 + (int) Math.round(1.6 * patch)) return null;
    if (depth > 0) return biome == MANGROVE_SWAMP ? MUD : DIRT;
    return turf();
  }

  private Block turf() {
    return switch (biome) {
      case MANGROVE_SWAMP -> patch > .3 ? GRASS : MUD;
      case MUSHROOM_FIELDS -> MYCELIUM;
      case OLD_GROWTH_PINE_TAIGA -> between(PODZOL, .2, COARSE, -.45);
      case TAIGA -> fine > .5 ? PODZOL : GRASS;
      case BAMBOO_JUNGLE -> patch > -.1 ? PODZOL : GRASS;
      case PALE_GARDEN -> patch > .1 ? PALE_MOSS : GRASS;
      case JUNGLE -> patch > .45 ? MOSS : GRASS;
      case SAVANNA -> patch > .5 ? COARSE : GRASS;
      case WINDSWEPT_SAVANNA -> between(COARSE, .35, STONE, -.4);
      case WINDSWEPT_HILLS, WINDSWEPT_FOREST -> between(STONE, .5, GRAVEL, -.6);
      default -> GRASS;
    };
  }

  /** Grass, except where the patch noise runs above one limit or below another. */
  private Block between(Block high, double above, Block low, double below) {
    if (patch > above) return high;
    return patch < below ? low : GRASS;
  }
}
