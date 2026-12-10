package com.shepherdjerred.thestorm.stats.domain;

import com.shepherdjerred.thestorm.stats.app.StatsWire;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.stream.Stream;

/**
 * The vanilla statistic keys behind {@link StatsWire.PlayerResources}. Both the live reader (online
 * players) and the saved-file reader (offline backfill) tally through {@link #tally(StatLookup)},
 * so the two can never count a resource differently.
 *
 * <p>Item groups count {@code minecraft:picked_up} (and {@code minecraft:crafted} where noted),
 * never {@code minecraft:used}: eating starter-kit food must not look like finding food.
 */
public final class ResourceGroups {

  /**
   * Edible items a player gathers or cooks. Junk and harmful edibles (rotten flesh, spider eyes,
   * poisonous potatoes, pufferfish, chorus fruit, suspicious stew) are left out on purpose.
   */
  public static final List<String> FOOD =
      keys(
          "apple",
          "golden_apple",
          "enchanted_golden_apple",
          "mushroom_stew",
          "bread",
          "porkchop",
          "cooked_porkchop",
          "cod",
          "salmon",
          "tropical_fish",
          "cooked_cod",
          "cooked_salmon",
          "cookie",
          "melon_slice",
          "dried_kelp",
          "beef",
          "cooked_beef",
          "chicken",
          "cooked_chicken",
          "carrot",
          "potato",
          "baked_potato",
          "golden_carrot",
          "pumpkin_pie",
          "rabbit",
          "cooked_rabbit",
          "rabbit_stew",
          "mutton",
          "cooked_mutton",
          "beetroot",
          "beetroot_soup",
          "sweet_berries",
          "glow_berries",
          "honey_bottle");

  /** Every log, stem, wood and hyphae block, stripped or not, plus bamboo blocks. */
  public static final List<String> LOGS = logKeys();

  public static final String CRAFTING_TABLE = "minecraft:crafting_table";

  public static final List<String> COBBLESTONE =
      keys("cobblestone", "cobbled_deepslate", "blackstone");

  public static final String STONE_PICKAXE = "minecraft:stone_pickaxe";

  public static final List<String> COAL_PICKUPS = keys("coal", "charcoal");

  public static final String CHARCOAL = "minecraft:charcoal";

  public static final List<String> IRON_PICKUPS =
      keys("raw_iron", "iron_ore", "deepslate_iron_ore", "iron_ingot");

  /** Vanilla counts furnace output taken by the player as {@code crafted}. */
  public static final String IRON_INGOT = "minecraft:iron_ingot";

  public static final String IRON_PICKAXE = "minecraft:iron_pickaxe";

  public static final List<String> DIAMOND_PICKUPS =
      keys("diamond", "diamond_ore", "deepslate_diamond_ore");

  public static final String SLEEP_IN_BED = "minecraft:sleep_in_bed";

  /**
   * Block-interaction custom statistics: every {@code interact_with_*}, {@code open_*} and {@code
   * inspect_*} statistic plus the remaining single-block interactions.
   */
  public static final List<String> INTERACTIONS =
      keys(
          "interact_with_anvil",
          "interact_with_beacon",
          "interact_with_blast_furnace",
          "interact_with_brewingstand",
          "interact_with_campfire",
          "interact_with_cartography_table",
          "interact_with_crafting_table",
          "interact_with_furnace",
          "interact_with_grindstone",
          "interact_with_lectern",
          "interact_with_loom",
          "interact_with_smithing_table",
          "interact_with_smoker",
          "interact_with_stonecutter",
          "open_barrel",
          "open_chest",
          "open_enderchest",
          "open_shulker_box",
          "inspect_dispenser",
          "inspect_dropper",
          "inspect_hopper",
          "trigger_trapped_chest",
          "play_noteblock",
          "tune_noteblock",
          "ring_bell",
          "pot_flower",
          "use_cauldron",
          "fill_cauldron");

  private ResourceGroups() {}

  /** Reads one player's lifetime statistics by namespaced key. Missing values read as zero. */
  public interface StatLookup {

    /** {@code minecraft:picked_up} for an item key. */
    long pickedUp(String itemKey);

    /** {@code minecraft:crafted} for an item key. */
    long crafted(String itemKey);

    /** {@code minecraft:custom} for a custom statistic key. */
    long custom(String customKey);
  }

  /** Tallies every resource group from {@code lookup}; each count is non-negative. */
  public static StatsWire.PlayerResources tally(StatLookup lookup) {
    return new StatsWire.PlayerResources(
        sum(FOOD, lookup::pickedUp) + sum(FOOD, lookup::crafted),
        sum(LOGS, lookup::pickedUp),
        positive(lookup.crafted(CRAFTING_TABLE)),
        sum(COBBLESTONE, lookup::pickedUp),
        positive(lookup.crafted(STONE_PICKAXE)),
        sum(COAL_PICKUPS, lookup::pickedUp) + positive(lookup.crafted(CHARCOAL)),
        sum(IRON_PICKUPS, lookup::pickedUp),
        positive(lookup.crafted(IRON_INGOT)),
        positive(lookup.crafted(IRON_PICKAXE)),
        sum(DIAMOND_PICKUPS, lookup::pickedUp),
        positive(lookup.custom(SLEEP_IN_BED)),
        sum(INTERACTIONS, lookup::custom));
  }

  /** Every item key any group reads through {@code picked_up} or {@code crafted}. */
  public static Set<String> itemKeys() {
    var all = new LinkedHashSet<String>();
    Stream.of(FOOD, LOGS, COBBLESTONE, COAL_PICKUPS, IRON_PICKUPS, DIAMOND_PICKUPS)
        .forEach(all::addAll);
    all.addAll(List.of(CRAFTING_TABLE, STONE_PICKAXE, CHARCOAL, IRON_INGOT, IRON_PICKAXE));
    return Set.copyOf(all);
  }

  /** Every custom statistic key any group reads. */
  public static Set<String> customKeys() {
    var all = new LinkedHashSet<String>(INTERACTIONS);
    all.add(SLEEP_IN_BED);
    return Set.copyOf(all);
  }

  private static long sum(List<String> keys, java.util.function.ToLongFunction<String> read) {
    long total = 0L;
    for (var key : keys) {
      total += positive(read.applyAsLong(key));
    }
    return total;
  }

  private static long positive(long value) {
    return Math.max(0L, value);
  }

  private static List<String> keys(String... names) {
    return Stream.of(names).map(name -> "minecraft:" + name).toList();
  }

  private static List<String> logKeys() {
    var names = new ArrayList<String>();
    for (var wood :
        List.of(
            "oak",
            "spruce",
            "birch",
            "jungle",
            "acacia",
            "dark_oak",
            "mangrove",
            "cherry",
            "pale_oak",
            "poplar")) {
      names.addAll(
          List.of(
              wood + "_log",
              wood + "_wood",
              "stripped_" + wood + "_log",
              "stripped_" + wood + "_wood"));
    }
    for (var fungus : List.of("crimson", "warped")) {
      names.addAll(
          List.of(
              fungus + "_stem",
              fungus + "_hyphae",
              "stripped_" + fungus + "_stem",
              "stripped_" + fungus + "_hyphae"));
    }
    names.addAll(List.of("bamboo_block", "stripped_bamboo_block"));
    return keys(names.toArray(String[]::new));
  }
}
