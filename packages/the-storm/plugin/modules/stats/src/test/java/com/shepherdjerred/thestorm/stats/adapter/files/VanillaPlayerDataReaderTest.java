package com.shepherdjerred.thestorm.stats.adapter.files;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.app.VanillaPlayerData;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.time.Instant;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

final class VanillaPlayerDataReaderTest {

  private static final Logger LOG = LoggerFactory.getLogger(VanillaPlayerDataReaderTest.class);
  private static final UUID ALICE = UUID.fromString("11111111-1111-4111-8111-111111111111");
  private static final UUID CORRUPT = UUID.fromString("22222222-2222-4222-8222-222222222222");
  private static final UUID OVERSIZED = UUID.fromString("33333333-3333-4333-8333-333333333333");

  private static final Instant SAVED = Instant.parse("2026-12-31T12:00:00Z");

  @TempDir Path tempDir;

  @Test
  void readsMinecraft263StatsAndAdvancementsAndSkipsRecipesCorruptAndOversizedFiles()
      throws Exception {
    var statsDir = tempDir.resolve("stats");
    var advDir = tempDir.resolve("advancements");
    Files.createDirectories(statsDir);
    Files.createDirectories(advDir);

    // Real Minecraft 26.3 stats JSON structure
    var statsJson =
        """
        {
          "DataVersion": 4784,
          "stats": {
            "minecraft:mined": {
              "minecraft:stone": 400,
              "minecraft:deepslate_diamond_ore": 14,
              "minecraft:iron_ore": 26,
              "minecraft:ancient_debris": 5,
              "minecraft:oak_log": 60
            },
            "minecraft:used": {
              "minecraft:cobblestone": 250,
              "minecraft:oak_planks": 100,
              "minecraft:diamond_pickaxe": 999,
              "minecraft:cooked_beef": 42
            },
            "minecraft:crafted": {
              "minecraft:torch": 128,
              "minecraft:iron_ingot": 64,
              "minecraft:crafting_table": 1,
              "minecraft:stone_pickaxe": 2,
              "minecraft:iron_pickaxe": 1,
              "minecraft:charcoal": 8,
              "minecraft:bread": 5
            },
            "minecraft:picked_up": {
              "minecraft:oak_log": 30,
              "minecraft:stripped_birch_log": 4,
              "minecraft:bamboo_block": 2,
              "minecraft:cobblestone": 100,
              "minecraft:cobbled_deepslate": 20,
              "minecraft:blackstone": 5,
              "minecraft:coal": 12,
              "minecraft:charcoal": 3,
              "minecraft:raw_iron": 9,
              "minecraft:iron_ingot": 2,
              "minecraft:diamond": 4,
              "minecraft:deepslate_diamond_ore": 1,
              "minecraft:cooked_beef": 6,
              "minecraft:apple": 3,
              "minecraft:sweet_berries": 7,
              "minecraft:rotten_flesh": 50
            },
            "minecraft:killed": {
              "minecraft:zombie": 80,
              "minecraft:ender_dragon": 1,
              "minecraft:wither": 2,
              "minecraft:warden": 1
            },
            "minecraft:custom": {
              "minecraft:walk_one_cm": 120000,
              "minecraft:sprint_one_cm": 54000,
              "minecraft:boat_one_cm": 15000,
              "minecraft:aviate_one_cm": 85000,
              "minecraft:horse_one_cm": 9000,
              "minecraft:damage_dealt": 4500,
              "minecraft:damage_taken": 2100,
              "minecraft:damage_blocked_by_shield": 600,
              "minecraft:time_since_death": 36000,
              "minecraft:mob_kills": 135,
              "minecraft:raid_win": 3,
              "minecraft:fish_caught": 22,
              "minecraft:animals_bred": 19,
              "minecraft:traded_with_villager": 47,
              "minecraft:open_chest": 88,
              "minecraft:play_time": 144000,
              "minecraft:sleep_in_bed": 4,
              "minecraft:interact_with_crafting_table": 11,
              "minecraft:interact_with_furnace": 6,
              "minecraft:open_barrel": 2,
              "minecraft:inspect_hopper": 1,
              "minecraft:ring_bell": 1,
              "minecraft:jump": 500
            }
          }
        }
        """;
    Files.writeString(statsDir.resolve(ALICE + ".json"), statsJson);
    Files.writeString(statsDir.resolve("not-a-uuid.json"), "{}");
    Files.writeString(statsDir.resolve(CORRUPT + ".json"), "{ invalid json");
    Files.write(
        statsDir.resolve(OVERSIZED + ".json"),
        new byte[(int) VanillaPlayerDataReader.MAX_FILE_BYTES + 16]);

    var advJson =
        """
        {
          "DataVersion": 4784,
          "thestorm:a_survival/home": {"done": true},
          "thestorm:a_survival/quest/1": {"done": true},
          "thestorm:b_tracks/governor/1": {"done": true},
          "thestorm:c_skills/mining/100": {"done": false},
          "thestorm:f_search/matches/1": {"done": true},
          "minecraft:story/mine_stone": {"done": true},
          "minecraft:nether/root": {"done": true},
          "minecraft:recipes/tools/stone_pickaxe": {"done": true},
          "otherplugin:custom/ignored": {"done": true}
        }
        """;
    Files.writeString(advDir.resolve(ALICE + ".json"), advJson);
    Files.writeString(advDir.resolve(CORRUPT + ".json"), "broken");

    var reader = new VanillaPlayerDataReader(tempDir, new DirectComputePool(), LOG);

    var discovered = reader.discoverPlayerUuids().get();
    assertThat(discovered).containsExactlyInAnyOrder(ALICE, CORRUPT, OVERSIZED);

    var aliceData = reader.readPlayer(ALICE).get();
    var stats = Objects.requireNonNull(aliceData.vanillaStats());
    assertThat(stats.blocksMined()).isEqualTo(505L);
    assertThat(stats.oresMined()).isEqualTo(45L);
    assertThat(stats.blocksPlaced()).isEqualTo(350L);
    assertThat(stats.itemsCrafted()).isEqualTo(209L);
    assertThat(stats.distanceWalkCm()).isEqualTo(120_000L);
    assertThat(stats.distanceSprintCm()).isEqualTo(54_000L);
    assertThat(stats.distanceBoatCm()).isEqualTo(15_000L);
    assertThat(stats.distanceElytraCm()).isEqualTo(85_000L);
    assertThat(stats.distanceHorseCm()).isEqualTo(9_000L);
    assertThat(stats.damageDealt()).isEqualTo(4_500L);
    assertThat(stats.damageTaken()).isEqualTo(2_100L);
    assertThat(stats.damageBlocked()).isEqualTo(600L);
    assertThat(stats.timeSinceDeathTicks()).isEqualTo(36_000L);
    assertThat(stats.mobKillsVanilla()).isEqualTo(135L);
    assertThat(stats.bossesSlain())
        .containsExactlyInAnyOrderEntriesOf(
            Map.of("ender_dragon", 1L, "wither", 2L, "warden", 1L, "elder_guardian", 0L));
    assertThat(stats.raidsWon()).isEqualTo(3L);
    assertThat(stats.fishCaught()).isEqualTo(22L);
    assertThat(stats.animalsBred()).isEqualTo(19L);
    assertThat(stats.villagerTrades()).isEqualTo(47L);
    assertThat(stats.chestsOpened()).isEqualTo(88L);
    assertThat(stats.playTicks()).isEqualTo(144_000L);

    // Food counts gathered and cooked food only: eaten starter food (used) and junk are excluded.
    assertThat(aliceData.resources())
        .isEqualTo(
            new StatsWire.PlayerResources(21L, 36L, 1L, 125L, 2L, 23L, 11L, 64L, 1L, 5L, 4L, 109L));

    var adv = aliceData.advancements();
    assertThat(adv.stormCount()).isEqualTo(4);
    assertThat(adv.vanillaCount()).isEqualTo(2);
    assertThat(adv.byTab())
        .containsEntry("a_survival", 2)
        .containsEntry("b_tracks", 1)
        .containsEntry("f_search", 1)
        .containsEntry("vanilla", 2)
        .doesNotContainKey("c_skills");

    var corruptData = reader.readPlayer(CORRUPT).get();
    assertThat(corruptData.vanillaStats()).isNull();
    assertThat(corruptData.resources()).isNull();
    assertThat(corruptData.advancements().stormCount()).isZero();

    var oversizedData = reader.readPlayer(OVERSIZED).get();
    assertThat(oversizedData.vanillaStats()).isNull();
    assertThat(oversizedData.resources()).isNull();
  }

  @Test
  void miningLeavesOutZerosAndGroupsUnlistedBlocks() throws Exception {
    var file =
        write(
            ALICE,
            mined("\"minecraft:stone\": 40, \"minecraft:dirt\": 0, \"minecraft:bookshelf\": 2"));
    Files.setLastModifiedTime(file, FileTime.from(SAVED));

    assertThat(reader().readMining().get())
        .containsExactly(
            new VanillaPlayerData.SavedMining(ALICE, SAVED, Map.of("stone", 40L, "other", 2L)));
  }

  @Test
  void miningReadsNothingWithoutStatisticsAndSkipsAFileItCannotParse() throws Exception {
    var reader = reader();
    assertThat(reader.readMining().get()).isEmpty();

    write(CORRUPT, "{ half a fi");
    assertThat(reader.readMining().get()).isEmpty();
  }

  @Test
  void miningSkipsOnlyAFileThatVanishedAfterItWasListed() throws Exception {
    var file = write(ALICE, mined("\"minecraft:stone\": 40"));
    Files.setLastModifiedTime(file, FileTime.from(SAVED));
    // A link to nothing is listed but can't be opened, like a file removed in between.
    Files.createSymbolicLink(
        file.resolveSibling(CORRUPT + ".json"), tempDir.resolve("removed.json"));

    assertThat(reader().readMining().get())
        .containsExactly(new VanillaPlayerData.SavedMining(ALICE, SAVED, Map.of("stone", 40L)));
  }

  @Test
  void anUnchangedStatisticsFileIsNotParsedAgain() throws Exception {
    var file = write(ALICE, mined("\"minecraft:stone\": 40"));
    Files.setLastModifiedTime(file, FileTime.from(SAVED));
    var reader = reader();
    var first = reader.readMining().get();

    // Same size and time: only reading it again would show the new count.
    Files.writeString(file, mined("\"minecraft:stone\": 99"));
    Files.setLastModifiedTime(file, FileTime.from(SAVED));
    assertThat(reader.readMining().get()).isEqualTo(first);

    Files.setLastModifiedTime(file, FileTime.from(SAVED.plusSeconds(60)));
    assertThat(reader.readMining().get())
        .containsExactly(
            new VanillaPlayerData.SavedMining(ALICE, SAVED.plusSeconds(60), Map.of("stone", 99L)));

    Files.delete(file);
    assertThat(reader.readMining().get()).isEmpty();
  }

  private VanillaPlayerDataReader reader() {
    return new VanillaPlayerDataReader(tempDir, new DirectComputePool(), LOG);
  }

  private Path write(UUID player, String json) throws IOException {
    var directory = Files.createDirectories(tempDir.resolve(Path.of("players", "stats")));
    return Files.writeString(directory.resolve(player + ".json"), json);
  }

  private static String mined(String counts) {
    return "{\"stats\": {\"minecraft:mined\": {" + counts + "}}}";
  }
}
