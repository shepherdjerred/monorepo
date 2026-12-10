package com.shepherdjerred.thestorm.stats.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.stats.app.StatsWire;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class ResourceGroupsTest {

  @Test
  void tallySumsEachGroupFromItsOwnStatisticAndIgnoresNegatives() {
    var pickedUp =
        Map.of(
            "minecraft:bread", 2L,
            "minecraft:cooked_cod", 3L,
            "minecraft:dark_oak_log", 10L,
            "minecraft:stripped_warped_hyphae", 1L,
            "minecraft:blackstone", 7L,
            "minecraft:charcoal", 2L,
            "minecraft:iron_ore", 4L,
            "minecraft:diamond_ore", 1L,
            "minecraft:crafting_table", 99L,
            "minecraft:apple", -5L);
    var crafted =
        Map.of(
            "minecraft:cooked_cod", 1L,
            "minecraft:crafting_table", 2L,
            "minecraft:stone_pickaxe", 1L,
            "minecraft:charcoal", 6L,
            "minecraft:iron_ingot", 9L,
            "minecraft:iron_pickaxe", 1L,
            "minecraft:oak_log", 50L);
    var custom =
        Map.of(
            "minecraft:sleep_in_bed", 3L,
            "minecraft:open_chest", 4L,
            "minecraft:use_cauldron", 1L,
            "minecraft:jump", 900L);

    var tally =
        ResourceGroups.tally(
            new ResourceGroups.StatLookup() {
              @Override
              public long pickedUp(String itemKey) {
                return pickedUp.getOrDefault(itemKey, 0L);
              }

              @Override
              public long crafted(String itemKey) {
                return crafted.getOrDefault(itemKey, 0L);
              }

              @Override
              public long custom(String customKey) {
                return custom.getOrDefault(customKey, 0L);
              }
            });

    // Picked-up crafting tables and crafted logs belong to no group; jump is no interaction.
    assertThat(tally)
        .isEqualTo(new StatsWire.PlayerResources(6L, 11L, 2L, 7L, 1L, 8L, 4L, 9L, 1L, 1L, 3L, 5L));
  }

  @Test
  void groupsHaveNoDuplicateKeys() {
    for (var group :
        List.of(
            ResourceGroups.FOOD,
            ResourceGroups.LOGS,
            ResourceGroups.COBBLESTONE,
            ResourceGroups.COAL_PICKUPS,
            ResourceGroups.IRON_PICKUPS,
            ResourceGroups.DIAMOND_PICKUPS,
            ResourceGroups.INTERACTIONS)) {
      assertThat(group).doesNotHaveDuplicates().allMatch(key -> key.startsWith("minecraft:"));
    }
  }
}
