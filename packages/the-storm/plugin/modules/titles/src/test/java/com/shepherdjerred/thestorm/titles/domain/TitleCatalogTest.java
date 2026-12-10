package com.shepherdjerred.thestorm.titles.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import java.util.Set;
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
  void skillTierUnlocksAtExactThresholds() {
    var below = snapshot(Map.of("mining", 99), 99, Map.of(), activity(0, 0, 0, 0));
    assertThat(TitleCatalog.unlockedIds(below)).doesNotContain("mining_apprentice");

    var grandmaster = snapshot(Map.of("mining", 1000), 1000, Map.of(), activity(0, 0, 0, 0));
    assertThat(TitleCatalog.unlockedIds(grandmaster))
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
    assertThat(TitleCatalog.unlockedIds(snap))
        .contains("veteran", "champion", "stormforged")
        .doesNotContain("ascendant");

    var max = snapshot(Map.of(), 20_000, Map.of(), activity(0, 0, 0, 0));
    assertThat(TitleCatalog.unlockedIds(max)).contains("ascendant");
  }

  @Test
  void trackTitlesUnlockAtLevelsOneThreeAndFive() {
    var snap = snapshot(Map.of(), 0, Map.of("spellcaster", 3, "governor", 5), activity(0, 0, 0, 0));
    assertThat(TitleCatalog.unlockedIds(snap))
        .contains("spellcaster_1", "spellcaster_3", "governor_1", "governor_3", "governor_5")
        .doesNotContain("spellcaster_5", "mechanic_1");
  }

  @Test
  void playtimeQuestsArenaAndAdvancementTitlesUnlockAtThresholds() {
    var snap = snapshot(Map.of(), 0, Map.of(), activity(100, 20, 50, 50));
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
  }

  @Test
  void newQuestAndArenaTitlesUnlockAtTheirExactThresholds() {
    var below = snapshot(Map.of(), 0, Map.of(), activity(0, 49, 24, 0));
    assertThat(TitleCatalog.unlockedIds(below)).doesNotContain("questkeeper", "arena_veteran");

    var reached = snapshot(Map.of(), 0, Map.of(), activity(0, 50, 25, 0));
    assertThat(TitleCatalog.unlockedIds(reached)).contains("questkeeper", "arena_veteran");
  }

  @Test
  void seasonalTitleRequiresDurableGrant() {
    var id = "seasonal_winter_vigil_2026";
    var title = TitleCatalog.byId(id).orElseThrow();
    assertThat(title.displayName()).isEqualTo("Winter Vigil 2026");
    assertThat(TitleCatalog.holds(title, TitleProgressSnapshot.empty(), Set.of())).isFalse();
    assertThat(TitleCatalog.holds(title, TitleProgressSnapshot.empty(), Set.of(id))).isTrue();
    assertThat(TitleCatalog.heldIds(TitleProgressSnapshot.empty(), Set.of(id))).contains(id);
    assertThat(TitleCatalog.byId("seasonal_<red>_2026")).isEmpty();
    var named = TitleCatalog.byId("seasonal_winter_vigil_2026", "Winter's <Vigil>").orElseThrow();
    assertThat(named.displayName()).isEqualTo("Winter's <Vigil> 2026");
    assertThat(named.miniMessage()).contains("\\<Vigil>");
    assertThat(
            TitleCatalog.byId("seasonal_winter_vigil_2026", "<red>Event")
                .orElseThrow()
                .miniMessage())
        .contains("\\<red>");
  }

  @Test
  void newlyUnlockedIsEveryUnrecordedUnlockInCatalogOrderEvenAcrossSeveralThresholds() {
    // A jump past two thresholds at once reports both; a level between thresholds reports none.
    var jumped = snapshot(Map.of("mining", 500), 500, Map.of(), activity(0, 0, 0, 0));
    assertThat(TitleCatalog.newlyUnlocked(jumped, Set.of("newcomer", "mining_apprentice")))
        .extracting(TitleDefinition::id)
        .containsExactly("mining_journeyman", "mining_expert");

    var between = snapshot(Map.of("mining", 150), 150, Map.of(), activity(0, 0, 0, 0));
    assertThat(TitleCatalog.newlyUnlocked(between, Set.of("newcomer", "mining_apprentice")))
        .isEmpty();

    // Crossing an advancement threshold by more than one (10 -> 12) is still caught.
    var advancements = snapshot(Map.of(), 0, Map.of(), activity(0, 0, 0, 12));
    assertThat(TitleCatalog.newlyUnlocked(advancements, Set.of("newcomer")))
        .extracting(TitleDefinition::id)
        .containsExactly("trailblazer");
  }

  @Test
  void firstCheckAndRestoredProgressAreQuietWhileEarnedProgressIsAnnounced() {
    var snap = snapshot(Map.of(), 0, Map.of(), activity(5, 0, 0, 0));

    var first = TitleCatalog.plan(snap, Set.of(), false);
    assertThat(first.announce()).isFalse();
    assertThat(first.titles())
        .extracting(TitleDefinition::id)
        .containsExactly("newcomer", "traveler");

    var restored = TitleCatalog.plan(snap, Set.of("newcomer"), true);
    assertThat(restored.announce()).isFalse();
    assertThat(restored.titles()).extracting(TitleDefinition::id).containsExactly("traveler");

    var earned = TitleCatalog.plan(snap, Set.of("newcomer"), false);
    assertThat(earned.announce()).isTrue();
    assertThat(earned.titles()).extracting(TitleDefinition::id).containsExactly("traveler");

    assertThat(TitleCatalog.plan(snap, Set.of("newcomer", "traveler"), false).isEmpty()).isTrue();
  }

  @Test
  void aLoadingSourceIsNeitherUnlockedNorLockedYet() {
    var loading =
        new TitleProgressSnapshot(
            new TitleProgressSnapshot.SkillSnapshot(Map.of(), 0),
            Map.of(),
            activity(0, 0, 0, 0),
            Set.of(),
            false,
            Set.of(TitleSource.QUEST));
    var adventurer = TitleCatalog.byId("adventurer").orElseThrow();
    var traveler = TitleCatalog.byId("traveler").orElseThrow();

    assertThat(TitleCatalog.isUnlocked(adventurer, loading)).isFalse();
    assertThat(TitleCatalog.newlyUnlocked(loading, Set.of("newcomer"))).isEmpty();
    // Still shown while loading, and equippable if it was recorded before.
    assertThat(TitleCatalog.stillHeld(adventurer, loading)).isTrue();
    assertThat(TitleCatalog.holds(adventurer, loading, Set.of("adventurer"))).isTrue();
    assertThat(TitleCatalog.holds(adventurer, loading, Set.of())).isFalse();
    // A loaded source judges live progress, whatever was recorded.
    assertThat(TitleCatalog.stillHeld(traveler, loading)).isFalse();
    assertThat(TitleCatalog.holds(traveler, loading, Set.of("traveler"))).isFalse();
    assertThat(TitleCatalog.heldIds(loading, Set.of("adventurer", "traveler")))
        .containsExactlyInAnyOrder("newcomer", "adventurer");
  }

  @Test
  void staffIsHeldOnlyWithItsPermissionNode() {
    var staff = TitleCatalog.byId("staff").orElseThrow();
    assertThat(staff.meta().source()).isEqualTo(TitleSource.PERMISSION);
    assertThat(staff.meta().requirementKey()).isEqualTo("thestorm.titles.staff");
    assertThat(TitleCatalog.permissionNodes()).containsExactly("thestorm.titles.staff");

    var without = TitleProgressSnapshot.empty();
    var with =
        new TitleProgressSnapshot(
            new TitleProgressSnapshot.SkillSnapshot(Map.of(), 0),
            Map.of(),
            activity(0, 0, 0, 0),
            Set.of("thestorm.titles.staff"),
            false,
            Set.of());
    assertThat(TitleCatalog.isUnlocked(staff, without)).isFalse();
    assertThat(TitleCatalog.stillHeld(staff, without)).isFalse();
    assertThat(TitleCatalog.isUnlocked(staff, with)).isTrue();
    assertThat(TitleCatalog.newlyUnlocked(with, Set.of("newcomer")))
        .extracting(TitleDefinition::id)
        .containsExactly("staff");
    // A recorded unlock does not keep it once the node is gone.
    assertThat(TitleCatalog.holds(staff, without, Set.of("staff"))).isFalse();
  }

  @Test
  void ogIsHeldByLegacyPlayersAndKeptWhileTheFlagCannotBeRead() {
    var og = TitleCatalog.byId(TitleCatalog.OG_ID).orElseThrow();
    assertThat(og.displayName()).isEqualTo("OG");
    assertThat(og.meta().source()).isEqualTo(TitleSource.LEGACY);
    assertThat(og.meta().requirementHint()).isEqualTo("Played on The Storm before 2026");

    var newcomer = TitleProgressSnapshot.empty();
    var legacy = legacy(true, Set.of());
    var unknown = legacy(false, Set.of(TitleSource.LEGACY));
    assertThat(TitleCatalog.isUnlocked(og, newcomer)).isFalse();
    assertThat(TitleCatalog.isUnlocked(og, legacy)).isTrue();
    // A legacy player's first check records OG quietly, as a title held before the check.
    var first = TitleCatalog.plan(legacy, Set.of(), true);
    assertThat(first.announce()).isFalse();
    assertThat(first.titles()).extracting(TitleDefinition::id).contains(TitleCatalog.OG_ID);
    // A staff grant seen while playing is announced.
    assertThat(TitleCatalog.plan(legacy, Set.of("newcomer"), false).announce()).isTrue();
    // An unreadable flag keeps a recorded OG and unlocks nothing new.
    assertThat(TitleCatalog.holds(og, unknown, Set.of(TitleCatalog.OG_ID))).isTrue();
    assertThat(TitleCatalog.holds(og, unknown, Set.of())).isFalse();
    // A flag turned off (or a revoked grant) drops it, whatever was recorded.
    assertThat(TitleCatalog.holds(og, newcomer, Set.of(TitleCatalog.OG_ID))).isFalse();
  }

  private static TitleProgressSnapshot legacy(boolean legacy, Set<TitleSource> pending) {
    return new TitleProgressSnapshot(
        new TitleProgressSnapshot.SkillSnapshot(Map.of(), 0),
        Map.of(),
        activity(0, 0, 0, 0),
        Set.of(),
        legacy,
        pending);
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
        false,
        Set.of());
  }

  private static TitleProgressSnapshot.ActivitySnapshot activity(
      int playtime, int quests, int wave, int advancements) {
    return new TitleProgressSnapshot.ActivitySnapshot(playtime, quests, wave, advancements);
  }
}
