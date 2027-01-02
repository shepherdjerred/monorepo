package com.shepherdjerred.thestorm.stats.domain;

import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/** Which mined block types Stats hears about by name. */
public final class MinedBlocks {

  /** Every block type that is not listed, counted together so totals still add up. */
  public static final String OTHER = "other";

  /**
   * The block types sent by name, without the {@code minecraft:} namespace. storm-stats limits how
   * many types one player may have ({@code maxMinedTypes}), so this list and {@link #OTHER} must
   * stay within it.
   *
   * <p>Types may be added but never removed. Stats keeps each day's lifetime counts, so adding one
   * moves its past count out of {@code other} on that day.
   */
  public static final Set<String> LISTED =
      Set.of(
          // Ores
          "coal_ore",
          "deepslate_coal_ore",
          "iron_ore",
          "deepslate_iron_ore",
          "copper_ore",
          "deepslate_copper_ore",
          "gold_ore",
          "deepslate_gold_ore",
          "redstone_ore",
          "deepslate_redstone_ore",
          "emerald_ore",
          "deepslate_emerald_ore",
          "lapis_ore",
          "deepslate_lapis_ore",
          "diamond_ore",
          "deepslate_diamond_ore",
          "nether_gold_ore",
          "nether_quartz_ore",
          "ancient_debris",
          // Stone
          "stone",
          "cobblestone",
          "mossy_cobblestone",
          "deepslate",
          "cobbled_deepslate",
          "granite",
          "diorite",
          "andesite",
          "tuff",
          "calcite",
          "dripstone_block",
          "pointed_dripstone",
          "smooth_basalt",
          "amethyst_block",
          "amethyst_cluster",
          "obsidian",
          "sandstone",
          "red_sandstone",
          "terracotta",
          "white_terracotta",
          "orange_terracotta",
          "yellow_terracotta",
          "brown_terracotta",
          "red_terracotta",
          "light_gray_terracotta",
          // Soil, sand, snow and ice
          "dirt",
          "grass_block",
          "coarse_dirt",
          "rooted_dirt",
          "podzol",
          "mycelium",
          "mud",
          "clay",
          "gravel",
          "sand",
          "red_sand",
          "snow",
          "snow_block",
          "ice",
          "packed_ice",
          "blue_ice",
          "moss_block",
          "sculk",
          // Logs and stems
          "oak_log",
          "spruce_log",
          "birch_log",
          "jungle_log",
          "acacia_log",
          "dark_oak_log",
          "mangrove_log",
          "cherry_log",
          "pale_oak_log",
          "mangrove_roots",
          "crimson_stem",
          "warped_stem",
          "mushroom_stem",
          "bamboo",
          // Nether and End terrain
          "netherrack",
          "basalt",
          "blackstone",
          "soul_sand",
          "soul_soil",
          "magma_block",
          "glowstone",
          "crimson_nylium",
          "warped_nylium",
          "nether_wart_block",
          "warped_wart_block",
          "shroomlight",
          "end_stone",
          "chorus_plant",
          "chorus_flower",
          // Crops
          "wheat",
          "carrots",
          "potatoes",
          "beetroots",
          "nether_wart",
          "melon",
          "pumpkin",
          "sugar_cane",
          "cactus",
          "cocoa",
          "sweet_berry_bush",
          "kelp",
          "kelp_plant");

  private MinedBlocks() {}

  /** {@code mined} with every unlisted type added up as {@link #OTHER}. */
  public static Map<String, Long> grouped(Map<String, Long> mined) {
    var grouped = new TreeMap<String, Long>();
    mined.forEach(
        (type, count) -> grouped.merge(LISTED.contains(type) ? type : OTHER, count, Long::sum));
    return grouped;
  }
}
