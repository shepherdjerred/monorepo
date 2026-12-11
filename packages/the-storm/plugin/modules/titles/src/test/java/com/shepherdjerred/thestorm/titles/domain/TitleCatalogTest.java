package com.shepherdjerred.thestorm.titles.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

final class TitleCatalogTest {
  private static final TitleCatalog CATALOG = TitleCatalog.of(List.of());

  @Test
  void starterNewcomerIsDefaultAndUnlockedOnEmptySnapshot() {
    var empty = TitleProgressSnapshot.empty();
    assertThat(CATALOG.defaultTitle().id()).isEqualTo("newcomer");
    assertThat(CATALOG.defaultTitle().displayName()).isEqualTo("Newcomer");
    assertThat(CATALOG.defaultTitle().miniMessage()).isEqualTo("<gray>Newcomer</gray>");
    assertThat(CATALOG.unlockedIds(empty)).containsExactly("newcomer");
  }

  @Test
  void skillTierUnlocksAtExactThresholds() {
    var below = snapshot(Map.of("mining", 99), 99, Map.of(), activity(0, 0, 0, 0));
    assertThat(CATALOG.unlockedIds(below)).doesNotContain("mining_apprentice");

    var grandmaster = snapshot(Map.of("mining", 1000), 1000, Map.of(), activity(0, 0, 0, 0));
    assertThat(CATALOG.unlockedIds(grandmaster))
        .contains(
            "mining_apprentice",
            "mining_journeyman",
            "mining_expert",
            "mining_master",
            "mining_grandmaster",
            "veteran");
  }

  @Test
  void powerLevelTitlesUnlockAtMilestones() {
    var snap = snapshot(Map.of(), 10_000, Map.of(), activity(0, 0, 0, 0));
    assertThat(CATALOG.unlockedIds(snap))
        .contains("veteran", "champion", "stormforged")
        .doesNotContain("ascendant");

    var max = snapshot(Map.of(), 20_000, Map.of(), activity(0, 0, 0, 0));
    assertThat(CATALOG.unlockedIds(max)).contains("ascendant");
  }

  @Test
  void trackTitlesUnlockAtLevelsOneThreeAndFive() {
    var snap = snapshot(Map.of(), 0, Map.of("spellcaster", 3, "governor", 5), activity(0, 0, 0, 0));
    assertThat(CATALOG.unlockedIds(snap))
        .contains("spellcaster_1", "spellcaster_3", "governor_1", "governor_3", "governor_5")
        .doesNotContain("spellcaster_5", "mechanic_1");
  }

  @Test
  void playtimeQuestsArenaAndAdvancementTitlesUnlockAtThresholds() {
    var snap = snapshot(Map.of(), 0, Map.of(), activity(100, 20, 50, 50));
    assertThat(CATALOG.unlockedIds(snap))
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
  }

  @Test
  void newlyUnlockedIsEveryUnrecordedUnlockInCatalogOrderEvenAcrossSeveralThresholds() {
    // A jump past two thresholds at once reports both; a level between thresholds reports none.
    var jumped = snapshot(Map.of("mining", 500), 500, Map.of(), activity(0, 0, 0, 0));
    assertThat(CATALOG.newlyUnlocked(jumped, Set.of("newcomer", "mining_apprentice")))
        .extracting(TitleDefinition::id)
        .containsExactly("mining_journeyman", "mining_expert");

    var between = snapshot(Map.of("mining", 150), 150, Map.of(), activity(0, 0, 0, 0));
    assertThat(CATALOG.newlyUnlocked(between, Set.of("newcomer", "mining_apprentice"))).isEmpty();

    // Crossing an advancement threshold by more than one (10 -> 12) is still caught.
    var advancements = snapshot(Map.of(), 0, Map.of(), activity(0, 0, 0, 12));
    assertThat(CATALOG.newlyUnlocked(advancements, Set.of("newcomer")))
        .extracting(TitleDefinition::id)
        .containsExactly("trailblazer");
  }

  @Test
  void firstCheckAndRestoredProgressAreQuietWhileEarnedProgressIsAnnounced() {
    var snap = snapshot(Map.of(), 0, Map.of(), activity(5, 0, 0, 0));

    var first = CATALOG.plan(snap, Set.of(), false);
    assertThat(first.announce()).isFalse();
    assertThat(first.titles())
        .extracting(TitleDefinition::id)
        .containsExactly("newcomer", "traveler");

    var restored = CATALOG.plan(snap, Set.of("newcomer"), true);
    assertThat(restored.announce()).isFalse();
    assertThat(restored.titles()).extracting(TitleDefinition::id).containsExactly("traveler");

    var earned = CATALOG.plan(snap, Set.of("newcomer"), false);
    assertThat(earned.announce()).isTrue();
    assertThat(earned.titles()).extracting(TitleDefinition::id).containsExactly("traveler");

    assertThat(CATALOG.plan(snap, Set.of("newcomer", "traveler"), false).isEmpty()).isTrue();
  }

  @Test
  void aLoadingSourceIsNeitherUnlockedNorLockedYet() {
    var loading =
        new TitleProgressSnapshot(
            new TitleProgressSnapshot.SkillSnapshot(Map.of(), 0),
            Map.of(),
            activity(0, 0, 0, 0),
            Set.of(),
            Set.of(),
            Set.of(TitleSource.QUEST));
    var adventurer = CATALOG.byId("adventurer").orElseThrow();
    var traveler = CATALOG.byId("traveler").orElseThrow();

    assertThat(TitleCatalog.isUnlocked(adventurer, loading)).isFalse();
    assertThat(CATALOG.newlyUnlocked(loading, Set.of("newcomer"))).isEmpty();
    // Still shown while loading, and equippable if it was recorded before.
    assertThat(TitleCatalog.stillHeld(adventurer, loading)).isTrue();
    assertThat(TitleCatalog.holds(adventurer, loading, Set.of("adventurer"))).isTrue();
    assertThat(TitleCatalog.holds(adventurer, loading, Set.of())).isFalse();
    // A loaded source judges live progress, whatever was recorded.
    assertThat(TitleCatalog.stillHeld(traveler, loading)).isFalse();
    assertThat(TitleCatalog.holds(traveler, loading, Set.of("traveler"))).isFalse();
    assertThat(CATALOG.heldIds(loading, Set.of("adventurer", "traveler")))
        .containsExactlyInAnyOrder("newcomer", "adventurer");
  }

  @Test
  void staffIsHeldOnlyWithItsPermissionNode() {
    var staff = CATALOG.byId("staff").orElseThrow();
    assertThat(staff.meta().source()).isEqualTo(TitleSource.PERMISSION);
    assertThat(staff.meta().requirementKey()).isEqualTo("thestorm.titles.staff");
    assertThat(CATALOG.permissionNodes()).containsExactly("thestorm.titles.staff");

    var without = TitleProgressSnapshot.empty();
    var with =
        new TitleProgressSnapshot(
            new TitleProgressSnapshot.SkillSnapshot(Map.of(), 0),
            Map.of(),
            activity(0, 0, 0, 0),
            Set.of("thestorm.titles.staff"),
            Set.of(),
            Set.of());
    assertThat(TitleCatalog.isUnlocked(staff, without)).isFalse();
    assertThat(TitleCatalog.stillHeld(staff, without)).isFalse();
    assertThat(TitleCatalog.isUnlocked(staff, with)).isTrue();
    assertThat(CATALOG.newlyUnlocked(with, Set.of("newcomer")))
        .extracting(TitleDefinition::id)
        .containsExactly("staff");
    // A recorded unlock does not keep it once the node is gone.
    assertThat(TitleCatalog.holds(staff, without, Set.of("staff"))).isFalse();
  }

  private static TitleProgressSnapshot snapshot(
      Map<String, Integer> skills,
      int power,
      Map<String, Integer> tracks,
      TitleProgressSnapshot.ActivitySnapshot activity) {
    return new TitleProgressSnapshot(
        new TitleProgressSnapshot.SkillSnapshot(skills, power),
        tracks,
        activity,
        Set.of(),
        Set.of(),
        Set.of());
  }

  private static TitleProgressSnapshot.ActivitySnapshot activity(
      int playtime, int quests, int wave, int advancements) {
    return new TitleProgressSnapshot.ActivitySnapshot(playtime, quests, wave, advancements);
  }
}
