package com.shepherdjerred.thestorm.advancements.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

final class GrantsTest {

  @Test
  void tenQuestsStopAtTenErrands() {
    assertThat(Grants.quests(10))
        .containsExactly("a_survival/quest/1", "a_survival/quest/5", "a_survival/quest/10");
    assertThat(Grants.quests(20))
        .containsExactly(
            "a_survival/quest/1",
            "a_survival/quest/5",
            "a_survival/quest/10",
            "a_survival/quest/20");
  }

  @Test
  void twentyFiveClaimsStopAtGrowingTown() {
    assertThat(Grants.town(true, 25))
        .containsExactly("a_survival/town/settled", "a_survival/town/1", "a_survival/town/25");
  }

  @Test
  void aPlayerWithoutATownEarnsNothing() {
    assertThat(Grants.town(false, 40)).isEmpty();
  }

  @Test
  void aFailedShardEarnsNothingAndATierEarnsEveryLowerTier() {
    assertThat(Grants.shard(0)).isEmpty();
    assertThat(Grants.shard(3))
        .containsExactly("a_survival/shard/1", "a_survival/shard/2", "a_survival/shard/3");
  }

  @Test
  void aTrackLevelEarnsEveryLowerLevel() {
    assertThat(Grants.track("mechanic", 3))
        .containsExactly("b_tracks/mechanic/1", "b_tracks/mechanic/2", "b_tracks/mechanic/3");
    assertThat(Grants.track("mechanic", 0)).isEmpty();
  }

  @Test
  void risingFrom240To260Awards250AndNot500() {
    assertThat(Grants.skillCrossed("mining", 240, 260)).containsExactly("c_skills/mining/250");
    assertThat(Grants.skill("mining", 260))
        .containsExactly("c_skills/mining/100", "c_skills/mining/250");
  }

  @Test
  void bestWave25Awards10And25Not40() {
    assertThat(Grants.waves(25))
        .containsExactly("e_arena/wave/1", "e_arena/wave/5", "e_arena/wave/10", "e_arena/wave/25");
  }

  @Test
  void newGameMilestonesAwardAtTheirThresholds() {
    assertThat(Grants.waves(49)).doesNotContain("e_arena/wave/50");
    assertThat(Grants.waves(50)).contains("e_arena/wave/50");
    assertThat(Grants.search(new Grants.SearchTotals(49, 0, 0, 24, 0, 0)))
        .contains("f_search/matches/10", "f_search/assists/5")
        .doesNotContain("f_search/matches/50", "f_search/assists/25");
    assertThat(Grants.search(new Grants.SearchTotals(50, 0, 0, 25, 0, 0)))
        .contains("f_search/matches/50", "f_search/assists/25");
  }

  @Test
  void objectiveMilestonesUseSeparateCounts() {
    assertThat(Grants.objectives(new Grants.ObjectiveCounts(10, 1, 0, 5, 2)))
        .contains("f_search/arms/1", "f_search/arms/10", "f_search/defuses/1", "f_search/maps")
        .doesNotContain(
            "f_search/arms/50", "f_search/defuses/10", "f_search/explosions/1", "f_search/kits");
    assertThat(Grants.objectives(new Grants.ObjectiveCounts(50, 50, 50, 5, 3)))
        .contains(
            "f_search/arms/50", "f_search/defuses/50", "f_search/explosions/50", "f_search/kits");
  }

  @Test
  void shopAwardsRequireTheirOwnThresholds() {
    assertThat(Grants.shops(new Grants.ShopCounts(1, 10, 1, true, false, 5, 4, 1)))
        .contains(
            "a_survival/shop/open",
            "a_survival/shop/customer/10",
            "a_survival/shop/merchant/1",
            "a_survival/shop/partners/5")
        .doesNotContain(
            "a_survival/shop/barter", "a_survival/shop/materials/5", "a_survival/shop/merchant/10");
    assertThat(Grants.shops(new Grants.ShopCounts(0, 1, 0, true, true, 1, 1, 10)))
        .contains("a_survival/shop/barter", "a_survival/shop/merchants/10");
  }

  @Test
  void mechanicCombinationsRequireEveryAction() {
    assertThat(Grants.mechanics(java.util.Set.of("lift", "bridge", "door")))
        .contains("a_survival/mechanics/lift")
        .doesNotContain("a_survival/mechanics/moving", "a_survival/mechanics/decorator");
    assertThat(
            Grants.mechanics(
                java.util.Set.of("lift", "bridge", "door", "gate", "painting", "sign_copy")))
        .contains("a_survival/mechanics/moving", "a_survival/mechanics/decorator");
  }

  @Test
  void bossesRequireAnActualColosseumClear() {
    assertThat(Grants.colosseumBoss("colosseum", "hexmaster"))
        .containsExactly("e_arena/boss/hexmaster");
    assertThat(Grants.colosseumBoss("colosseum", "warden")).containsExactly("e_arena/boss/warden");
    assertThat(Grants.colosseumBoss("colosseum", "other")).isEmpty();
    assertThat(Grants.colosseumBoss("other", "hexmaster")).isEmpty();
  }

  @Test
  void defeatIsNotTheLastWave() {
    assertThat(Grants.arenaNotice("DEFEAT", 72)).isEmpty();
    assertThat(Grants.arenaNotice("VICTORY", 72)).containsExactly("e_arena/clear");
    assertThat(Grants.waves(72)).doesNotContain("e_arena/clear");
  }

  @Test
  void tenWinsAwardRoundWonAndTenWinsOnly() {
    assertThat(Grants.search(new Grants.SearchTotals(10, 10, 0, 0, 0, 0)))
        .contains("f_search/wins/1", "f_search/wins/10")
        .doesNotContain("f_search/wins/25", "f_search/wins/50");
  }

  @Test
  void anAfkWinDoesNotCount() {
    assertThat(Grants.winsCountingThisMatch(10, true, true)).isEqualTo(9);
    assertThat(
            Grants.search(
                new Grants.SearchTotals(
                    10, Grants.winsCountingThisMatch(10, true, true), 0, 0, 0, 0)))
        .contains("f_search/wins/1")
        .doesNotContain("f_search/wins/10");
    assertThat(Grants.winsCountingThisMatch(10, true, false)).isEqualTo(10);
  }

  @Test
  void aKillstreakRewardEarnsTheKillstreak() {
    assertThat(Grants.search(new Grants.SearchTotals(1, 0, 2, 0, 0, 1)))
        .contains("f_search/killstreak");
    assertThat(Grants.search(new Grants.SearchTotals(1, 0, 2, 0, 0, 0)))
        .doesNotContain("f_search/killstreak");
  }

  @Test
  void aWinWithoutAMatchIsCorrupt() {
    assertThatThrownBy(() -> Grants.search(new Grants.SearchTotals(0, 1, 0, 0, 0, 0)))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
