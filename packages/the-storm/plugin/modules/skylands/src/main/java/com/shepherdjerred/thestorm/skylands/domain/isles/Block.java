package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.Collection;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;

/**
 * One block state, such as {@code oak_log[axis=y]}. Equal states are the same object, so a chunk
 * holds references and what a block counts as is worked out once.
 */
public final class Block {
  private static final ConcurrentMap<String, Block> KNOWN = new ConcurrentHashMap<>();

  private static final Set<String> TURF =
      Set.of("dirt", "podzol", "coarse_dirt", "moss_block", "pale_moss_block", "mud");
  private static final Set<String> SOIL =
      Set.of(
          "grass_block",
          "dirt",
          "coarse_dirt",
          "rooted_dirt",
          "podzol",
          "mycelium",
          "moss_block",
          "pale_moss_block",
          "mud",
          "farmland");
  private static final Set<String> PLANTS =
      Set.of(
          "short_grass",
          "tall_grass",
          "fern",
          "large_fern",
          "bush",
          "allium",
          "oxeye_daisy",
          "cornflower",
          "dandelion",
          "azure_bluet",
          "poppy",
          "lily_of_the_valley",
          "blue_orchid",
          "red_tulip",
          "orange_tulip",
          "white_tulip",
          "pink_tulip",
          "sunflower",
          "lilac",
          "rose_bush",
          "peony",
          "firefly_bush",
          "wildflowers",
          "pink_petals");
  private static final Set<String> COVER =
      Set.of(
          "snow",
          "bamboo",
          "sugar_cane",
          "cactus",
          "melon",
          "pumpkin",
          "sweet_berry_bush",
          "dead_bush",
          "brown_mushroom",
          "red_mushroom",
          "moss_carpet",
          "pale_moss_carpet",
          "leaf_litter");
  private static final Set<String> ROCK = Set.of("stone", "tuff", "andesite", "granite", "diorite");

  /** Clears whatever is there. A chunk never stores it. */
  static final Block AIR = of("air");

  private final String state;
  private final String name;
  private final boolean rock;
  private final boolean turf;
  private final boolean soil;
  private final boolean plant;
  private final boolean cover;

  private Block(String state) {
    var properties = state.indexOf('[');
    this.state = state;
    name = properties < 0 ? state : state.substring(0, properties);
    rock = ROCK.contains(state) || state.startsWith("deepslate");
    turf = TURF.contains(state) || state.startsWith("grass_block");
    soil = SOIL.contains(name);
    plant = PLANTS.contains(name);
    cover = COVER.contains(name);
  }

  static Block of(String state) {
    return KNOWN.computeIfAbsent(state, Block::new);
  }

  /** Every state named so far. After the world is loaded, nearly every state it can place. */
  public static Collection<Block> known() {
    return List.copyOf(KNOWN.values());
  }

  /** The state without a namespace, as block data is written. */
  public String state() {
    return state;
  }

  String name() {
    return name;
  }

  /** Natural rock, which caves cut and ore replaces. */
  boolean rock() {
    return rock;
  }

  /** Natural ground that wild plants grow on. */
  boolean turf() {
    return turf;
  }

  /** Ground that the plants of an authored piece can stand on. */
  boolean soil() {
    return soil;
  }

  boolean plant() {
    return plant;
  }

  /** Ground cover that grows or lies on the block below it. */
  boolean cover() {
    return cover;
  }

  boolean deep() {
    return state.startsWith("deepslate");
  }

  @Override
  public String toString() {
    return state;
  }
}
