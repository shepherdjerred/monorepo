package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.domain.GeoIpDatabase;
import com.shepherdjerred.thestorm.stats.domain.ResourceGroups;
import java.time.Instant;
import java.util.Arrays;
import java.util.Locale;
import java.util.Set;
import java.util.stream.Collectors;
import org.bukkit.Material;
import org.bukkit.Statistic;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

/** Validates {@link ResourceGroups} keys against the Paper API and the live statistics reader. */
final class PlayerResourcesTest {

  /** Edible items that are junk or harmful, so finding them is not finding food. */
  private static final Set<String> NOT_FOOD =
      Set.of(
          "minecraft:rotten_flesh",
          "minecraft:spider_eye",
          "minecraft:poisonous_potato",
          "minecraft:pufferfish",
          "minecraft:chorus_fruit",
          "minecraft:suspicious_stew");

  private ServerMock server;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  @Test
  void everyItemKeyIsARealItem() {
    for (var key : ResourceGroups.itemKeys()) {
      assertThat(PlayerStateReader.materialOf(key).isItem()).as(key).isTrue();
    }
  }

  @Test
  void everyCustomKeyMapsToADistinctUntypedStatistic() {
    var mapped =
        ResourceGroups.customKeys().stream()
            .map(PlayerStateReader::customStatisticOf)
            .collect(Collectors.toUnmodifiableSet());
    assertThat(mapped)
        .hasSameSizeAs(ResourceGroups.customKeys())
        .allMatch(statistic -> statistic.getType() == Statistic.Type.UNTYPED);
  }

  @Test
  void interactionsCoverEveryBukkitBlockInteractionStatistic() {
    var interactions =
        ResourceGroups.INTERACTIONS.stream()
            .map(PlayerStateReader::customStatisticOf)
            .collect(Collectors.toUnmodifiableSet());
    var bukkitInteractions =
        Arrays.stream(Statistic.values())
            .filter(statistic -> statistic.getType() == Statistic.Type.UNTYPED)
            .filter(statistic -> {
              var name = statistic.name();
              return name.startsWith("INTERACT_WITH_")
                  || name.startsWith("OPEN_")
                  || name.endsWith("_INTERACTION")
                  || name.endsWith("_OPENED")
                  || name.endsWith("_INSPECTED");
            })
            .collect(Collectors.toUnmodifiableSet());
    assertThat(bukkitInteractions).isNotEmpty();
    assertThat(interactions).containsAll(bukkitInteractions);
  }

  @Test
  void foodIsExactlyTheEdibleItemsExceptJunk() {
    var edible =
        Arrays.stream(Material.values())
            .filter(material -> !material.isLegacy() && material.isItem() && material.isEdible())
            .map(PlayerResourcesTest::keyOf)
            .filter(key -> !NOT_FOOD.contains(key))
            .collect(Collectors.toUnmodifiableSet());
    assertThat(ResourceGroups.FOOD).containsExactlyInAnyOrderElementsOf(edible);
  }

  @Test
  void logsAreExactlyTheLogStemWoodHyphaeAndBambooBlockItems() {
    var logs =
        Arrays.stream(Material.values())
            .filter(material -> !material.isLegacy() && material.isItem())
            .filter(material -> material != Material.MUSHROOM_STEM)
            .filter(material -> {
              var name = material.name();
              return name.endsWith("_LOG")
                  || name.endsWith("_WOOD")
                  || name.endsWith("_STEM")
                  || name.endsWith("_HYPHAE")
                  || name.endsWith("BAMBOO_BLOCK");
            })
            .map(PlayerResourcesTest::keyOf)
            .collect(Collectors.toUnmodifiableSet());
    assertThat(ResourceGroups.LOGS).containsExactlyInAnyOrderElementsOf(logs);
  }

  @Test
  void liveReaderTalliesPickupsCraftsAndCustomStatistics() {
    var player = server.addPlayer("Newcomer");
    player.setStatistic(Statistic.PICKUP, Material.COOKED_BEEF, 4);
    player.setStatistic(Statistic.PICKUP, Material.ROTTEN_FLESH, 30);
    player.setStatistic(Statistic.USE_ITEM, Material.BREAD, 12);
    player.setStatistic(Statistic.CRAFT_ITEM, Material.BREAD, 2);
    player.setStatistic(Statistic.PICKUP, Material.SPRUCE_LOG, 16);
    player.setStatistic(Statistic.PICKUP, Material.STRIPPED_CRIMSON_STEM, 1);
    player.setStatistic(Statistic.CRAFT_ITEM, Material.CRAFTING_TABLE, 1);
    player.setStatistic(Statistic.PICKUP, Material.COBBLESTONE, 40);
    player.setStatistic(Statistic.CRAFT_ITEM, Material.STONE_PICKAXE, 1);
    player.setStatistic(Statistic.PICKUP, Material.COAL, 6);
    player.setStatistic(Statistic.CRAFT_ITEM, Material.CHARCOAL, 2);
    player.setStatistic(Statistic.PICKUP, Material.RAW_IRON, 5);
    player.setStatistic(Statistic.CRAFT_ITEM, Material.IRON_INGOT, 5);
    player.setStatistic(Statistic.CRAFT_ITEM, Material.IRON_PICKAXE, 1);
    player.setStatistic(Statistic.PICKUP, Material.DIAMOND, 2);
    player.setStatistic(Statistic.SLEEP_IN_BED, 1);
    player.setStatistic(Statistic.CHEST_OPENED, 3);
    player.setStatistic(Statistic.CRAFTING_TABLE_INTERACTION, 7);
    player.setStatistic(Statistic.JUMP, 400);

    var reader =
        new PlayerStateReader(
            server,
            StatsPaperPorts.discover(new Services()),
            () -> Instant.parse("2026-12-01T00:00:00Z"),
            GeoIpDatabase.empty());

    assertThat(reader.resources(player))
        .isEqualTo(
            new StatsWire.PlayerResources(6L, 17L, 1L, 40L, 1L, 8L, 5L, 5L, 1L, 2L, 1L, 10L));
  }

  private static String keyOf(Material material) {
    return "minecraft:" + material.name().toLowerCase(Locale.ROOT);
  }
}
