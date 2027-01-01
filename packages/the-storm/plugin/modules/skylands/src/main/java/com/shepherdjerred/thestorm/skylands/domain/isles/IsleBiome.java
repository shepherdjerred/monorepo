package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Family.FROST;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Family.GROWTH;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Family.RUINS;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Family.STORM;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Family.TEMPERATE;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import org.jspecify.annotations.Nullable;

/**
 * The thirty vanilla biomes used, with how wooded each is and what grows. Trees are per fully
 * covered chunk.
 */
public enum IsleBiome {
  PLAINS(TEMPERATE, .35, "TREE 3 BIG_TREE 1"),
  SUNFLOWER_PLAINS(TEMPERATE, .25, "TREE 1"),
  FOREST(TEMPERATE, 7, "TREE 6 BIRCH 2 BIG_TREE 2"),
  FLOWER_FOREST(TEMPERATE, 3.5, "TREE 3 BIRCH 2"),
  BIRCH_FOREST(TEMPERATE, 7, "BIRCH 5 TALL_BIRCH 2"),
  DARK_FOREST(TEMPERATE, 9, "DARK_OAK 12 TREE 2 RED_MUSHROOM 1 BROWN_MUSHROOM 1"),
  CHERRY_GROVE(TEMPERATE, 2.8, "CHERRY 1"),
  MEADOW(TEMPERATE, .25, "BIG_TREE 1 BIRCH 1"),
  JUNGLE(GROWTH, 9, "JUNGLE 2 SMALL_JUNGLE 4 COCOA_TREE 3 JUNGLE_BUSH 4"),
  SPARSE_JUNGLE(GROWTH, 2.2, "SMALL_JUNGLE 2 COCOA_TREE 2 JUNGLE_BUSH 2"),
  BAMBOO_JUNGLE(GROWTH, 2.5, "JUNGLE 1 COCOA_TREE 1 JUNGLE_BUSH 2"),
  MANGROVE_SWAMP(GROWTH, 6, "MANGROVE 2 TALL_MANGROVE 3"),
  SWAMP(GROWTH, 3, "SWAMP 1"),
  SNOWY_PLAINS(FROST, .3, "REDWOOD 1"),
  ICE_SPIKES(FROST, 0, ""),
  GROVE(FROST, 5, "REDWOOD 3 TALL_REDWOOD 1"),
  SNOWY_TAIGA(FROST, 6, "REDWOOD 3 TALL_REDWOOD 1"),
  TAIGA(FROST, 7, "REDWOOD 3 TALL_REDWOOD 1"),
  OLD_GROWTH_PINE_TAIGA(FROST, 5, "MEGA_PINE 3 MEGA_REDWOOD 1 REDWOOD 3"),
  DESERT(RUINS, 0, ""),
  BADLANDS(RUINS, 0, ""),
  WOODED_BADLANDS(RUINS, 3.2, "TREE 1"),
  SAVANNA(RUINS, 1.4, "ACACIA 5 TREE 1"),
  WINDSWEPT_SAVANNA(RUINS, 1, "ACACIA 1"),
  WINDSWEPT_HILLS(STORM, .7, "REDWOOD 2 TREE 1"),
  WINDSWEPT_GRAVELLY_HILLS(STORM, .2, "REDWOOD 1"),
  WINDSWEPT_FOREST(STORM, 5, "REDWOOD 3 TREE 1"),
  PALE_GARDEN(STORM, 7, "PALE_OAK 9 PALE_OAK_CREAKING 1"),
  STONY_PEAKS(STORM, 0, ""),
  /** Belongs to no family: any small land may turn into it. */
  MUSHROOM_FIELDS(null, 1.2, "RED_MUSHROOM 1 BROWN_MUSHROOM 1");

  private final @Nullable Family family;
  private final double trees;

  /** Kinds of tree, each with its share. */
  private final String mix;

  IsleBiome(@Nullable Family family, double trees, String mix) {
    this.family = family;
    this.trees = trees;
    this.mix = mix;
  }

  public @Nullable Family family() {
    return family;
  }

  /** The vanilla biome's key, without its namespace. */
  public String key() {
    return name().toLowerCase(Locale.ROOT);
  }

  double trees() {
    return trees;
  }

  /** The server's name for a tree, picked by a roll of 0..1. */
  String tree(double roll) {
    var kinds = new ArrayList<String>();
    var words = new Words(mix);
    while (words.more()) {
      var kind = words.next();
      kinds.addAll(Collections.nCopies(words.integer(), kind));
    }
    return kinds.get((int) (roll * kinds.size()));
  }

  boolean snowy() {
    return this == SNOWY_PLAINS || this == ICE_SPIKES || this == GROVE || this == SNOWY_TAIGA;
  }

  boolean boggy() {
    return this == SWAMP || this == MANGROVE_SWAMP;
  }

  static List<IsleBiome> of(Family family) {
    return Arrays.stream(values()).filter(b -> b.family == family).toList();
  }
}
