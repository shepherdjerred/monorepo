package com.shepherdjerred.thestorm.titles.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;

final class TitleCatalogTest {

  @Test
  void starterNewcomerIsDefaultAndUnlockedOnEmptySnapshot() {
    var empty = TitleProgressSnapshot.empty();
    assertThat(TitleCatalog.defaultTitle().id()).isEqualTo("newcomer");
    assertThat(TitleCatalog.defaultTitle().displayName()).isEqualTo("Newcomer");
    assertThat(TitleCatalog.defaultTitle().miniMessage()).isEqualTo("<gray>Newcomer</gray>");
    assertThat(TitleCatalog.unlockedIds(empty)).containsExactly("newcomer");
  }

  @Test
  void skillTierUnlocksAtExactThresholdsAndReportsCrossings() {
    var below =
        new TitleProgressSnapshot(
            new TitleProgressSnapshot.SkillSnapshot(Map.of("mining", 99), 99),
            Map.of(),
            new TitleProgressSnapshot.ActivitySnapshot(0, 0, 0, 0));
    assertThat(TitleCatalog.unlockedIds(below)).doesNotContain("mining_apprentice");

    var grandmaster =
        new TitleProgressSnapshot(
            new TitleProgressSnapshot.SkillSnapshot(Map.of("mining", 1000), 1000),
            Map.of(),
            new TitleProgressSnapshot.ActivitySnapshot(0, 0, 0, 0));
    assertThat(TitleCatalog.unlockedIds(grandmaster))
        .contains(
            "mining_apprentice",
            "mining_journeyman",
            "mining_expert",
            "mining_master",
            "mining_grandmaster",
            "veteran");

    assertThat(TitleCatalog.newlyUnlockedForSkill("mining", 99, 100))
        .extracting(TitleDefinition::id)
        .containsExactly("mining_apprentice");
    assertThat(TitleCatalog.newlyUnlockedForSkill("mining", 240, 500))
        .extracting(TitleDefinition::id)
        .containsExactly("mining_journeyman", "mining_expert");
    assertThat(TitleCatalog.newlyUnlockedForSkill("mining", 100, 150)).isEmpty();
  }

  @Test
  void powerLevelTitlesUnlockAtMilestones() {
    var snap =
        new TitleProgressSnapshot(
            new TitleProgressSnapshot.SkillSnapshot(Map.of(), 10_000),
            Map.of(),
            new TitleProgressSnapshot.ActivitySnapshot(0, 0, 0, 0));
    assertThat(TitleCatalog.unlockedIds(snap))
        .contains("veteran", "champion", "stormforged")
        .doesNotContain("ascendant");

    var max =
        new TitleProgressSnapshot(
            new TitleProgressSnapshot.SkillSnapshot(Map.of(), 20_000),
            Map.of(),
            new TitleProgressSnapshot.ActivitySnapshot(0, 0, 0, 0));
    assertThat(TitleCatalog.unlockedIds(max)).contains("ascendant");
  }

  @Test
  void trackTitlesUnlockAtLevelsOneThreeAndFive() {
    var snap =
        new TitleProgressSnapshot(
            new TitleProgressSnapshot.SkillSnapshot(Map.of(), 0),
            Map.of("spellcaster", 3, "governor", 5),
            new TitleProgressSnapshot.ActivitySnapshot(0, 0, 0, 0));
    assertThat(TitleCatalog.unlockedIds(snap))
        .contains("spellcaster_1", "spellcaster_3", "governor_1", "governor_3", "governor_5")
        .doesNotContain("spellcaster_5", "mechanic_1");

    assertThat(TitleCatalog.newlyUnlockedForTrack("mechanic", 3))
        .extracting(TitleDefinition::id)
        .containsExactly("mechanic_3");
    assertThat(TitleCatalog.newlyUnlockedForTrack("mechanic", 2)).isEmpty();
  }

  @Test
  void playtimeQuestsArenaAndAdvancementTitlesUnlockAtThresholds() {
    var snap =
        new TitleProgressSnapshot(
            new TitleProgressSnapshot.SkillSnapshot(Map.of(), 0),
            Map.of(),
            new TitleProgressSnapshot.ActivitySnapshot(100, 20, 50, 50));
    assertThat(TitleCatalog.unlockedIds(snap))
        .contains(
            "traveler",
            "settler",
            "elder",
            "adventurer",
            "loremaster",
            "gladiator",
            "arena_champion",
            "trailblazer",
            "completionist")
        .doesNotContain("timeless", "legend");

    assertThat(TitleCatalog.newlyUnlockedForAdvancements(10))
        .extracting(TitleDefinition::id)
        .containsExactly("trailblazer");
  }
}
