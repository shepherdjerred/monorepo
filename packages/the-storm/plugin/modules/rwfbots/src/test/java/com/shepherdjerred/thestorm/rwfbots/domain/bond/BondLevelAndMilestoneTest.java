package com.shepherdjerred.thestorm.rwfbots.domain.bond;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Covers bond level resolution, perk values, milestone rules, and record settlement. */
final class BondLevelAndMilestoneTest {

  private static final UUID PLAYER = UUID.fromString("00000000-0000-0000-0000-000000000001");
  private static final Instant T0 = Instant.parse("2026-10-03T12:00:00Z");

  @Test
  void resolvesEveryLevelOnlyWhenPointsAndMilestoneGatesAreMet() {
    assertThat(BondLevel.resolve(29, Set.of(BondMilestone.FIRST_FIGHT)))
        .isEqualTo(BondLevel.STRANGER);
    assertThat(BondLevel.resolve(50, Set.of())).isEqualTo(BondLevel.STRANGER);

    assertThat(BondLevel.resolve(30, Set.of(BondMilestone.FIRST_FIGHT)))
        .isEqualTo(BondLevel.FAMILIAR);
    assertThat(BondLevel.resolve(150, Set.of(BondMilestone.FIRST_FIGHT)))
        .isEqualTo(BondLevel.FAMILIAR);

    var twoBasic = Set.of(BondMilestone.FIRST_FIGHT, BondMilestone.HELD_THE_LINE);
    assertThat(BondLevel.resolve(100, twoBasic)).isEqualTo(BondLevel.SQUADMATE);

    var fourBasic =
        Set.of(
            BondMilestone.FIRST_FIGHT,
            BondMilestone.HELD_THE_LINE,
            BondMilestone.WATCH_YOUR_BACK,
            BondMilestone.OBJECTIVE_PARTNER);
    assertThat(BondLevel.resolve(300, fourBasic)).isEqualTo(BondLevel.SQUADMATE);

    var fourWithHeroic =
        Set.of(
            BondMilestone.FIRST_FIGHT,
            BondMilestone.HELD_THE_LINE,
            BondMilestone.WATCH_YOUR_BACK,
            BondMilestone.HOLD_SEVEN);
    assertThat(BondLevel.resolve(250, fourWithHeroic)).isEqualTo(BondLevel.BATTLE_BUDDY);

    var sixNoLegendary =
        Set.of(
            BondMilestone.FIRST_FIGHT,
            BondMilestone.HELD_THE_LINE,
            BondMilestone.WATCH_YOUR_BACK,
            BondMilestone.OBJECTIVE_PARTNER,
            BondMilestone.THREE_MATCHES,
            BondMilestone.HOLD_SEVEN);
    assertThat(BondLevel.resolve(600, sixNoLegendary)).isEqualTo(BondLevel.BATTLE_BUDDY);

    var sixWithLegendary =
        Set.of(
            BondMilestone.FIRST_FIGHT,
            BondMilestone.HELD_THE_LINE,
            BondMilestone.WATCH_YOUR_BACK,
            BondMilestone.OBJECTIVE_PARTNER,
            BondMilestone.HOLD_SEVEN,
            BondMilestone.STAND_OF_TEN);
    assertThat(BondLevel.resolve(500, sixWithLegendary)).isEqualTo(BondLevel.SWORN_SHIELD);
  }

  @Test
  void perksNextByRankAndDescriptionsMatchSpecification() {
    assertThat(BondLevel.STRANGER.buddySlotBonus()).isEqualTo(0.0);
    assertThat(BondLevel.FAMILIAR.buddySlotBonus()).isEqualTo(0.30);
    assertThat(BondLevel.SQUADMATE.incomingDamageMultiplier()).isEqualTo(0.97);
    assertThat(BondLevel.SQUADMATE.sharedKillBurst()).isTrue();
    assertThat(BondLevel.SQUADMATE.clutchSaveBurst()).isFalse();
    assertThat(BondLevel.BATTLE_BUDDY.incomingDamageMultiplier()).isEqualTo(0.95);
    assertThat(BondLevel.BATTLE_BUDDY.clutchSaveBurst()).isTrue();
    assertThat(BondLevel.BATTLE_BUDDY.bonusFuseSeconds()).isEqualTo(0);
    assertThat(BondLevel.SWORN_SHIELD.incomingDamageMultiplier()).isEqualTo(0.92);
    assertThat(BondLevel.SWORN_SHIELD.bonusFuseSeconds()).isEqualTo(1);
    assertThat(BondLevel.SWORN_SHIELD.reactionBoostFrac()).isEqualTo(0.15);
    assertThat(BondLevel.SWORN_SHIELD.aimBoostFrac()).isEqualTo(0.12);
    assertThat(BondLevel.SWORN_SHIELD.coordinationBoost()).isEqualTo(0.15);

    assertThat(BondLevel.STRANGER.next()).contains(BondLevel.FAMILIAR);
    assertThat(BondLevel.SWORN_SHIELD.next()).isEmpty();
    assertThat(BondLevel.STRANGER.perkDescriptions()).isEmpty();
    assertThat(BondLevel.SWORN_SHIELD.perkDescriptions()).hasSize(6);

    for (var level : BondLevel.values()) {
      assertThat(BondLevel.byRank(level.rank())).isEqualTo(level);
    }
    assertThatThrownBy(() -> BondLevel.byRank(99)).isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void everyMilestoneChecksItsExactCriteriaAndRoundTripsByKey() {
    for (var milestone : BondMilestone.values()) {
      assertThat(BondMilestone.byKey(milestone.key())).contains(milestone);
    }
    assertThat(BondMilestone.byKey("nonexistent")).isEmpty();

    var fresh = BondRecord.fresh(PLAYER, "ash", T0);
    for (var milestone : BondMilestone.values()) {
      assertThat(milestone.achievedBy(fresh)).isFalse();
    }

    var veteran =
        new BondRecord(
            PLAYER,
            "ash",
            BondLevel.SWORN_SHIELD,
            600,
            10,
            5,
            1,
            25,
            10,
            5,
            2,
            1,
            Set.of(),
            List.of(),
            T0,
            T0);
    for (var milestone : BondMilestone.values()) {
      assertThat(milestone.achievedBy(veteran)).isTrue();
    }
  }

  @Test
  void settlementUnlocksMilestonesLevelsUpAndComputesDraftWeight() {
    var fresh = BondRecord.fresh(PLAYER, "ash", T0);
    assertThat(fresh.draftWeight()).isEqualTo(0.0);

    var memory =
        new BondMemory(
            BondMemory.idFor(PLAYER, "ash", BondMemory.Kind.LAST_STAND, "castle"),
            PLAYER,
            "ash",
            BondMemory.Kind.LAST_STAND,
            BondMemory.salienceOf(BondMemory.Kind.LAST_STAND, 4, ""),
            "castle",
            4,
            "",
            T0.plusSeconds(60));
    var delta =
        new BondMatchDelta(PLAYER, "ash", true, true, 4, 4, 0, 1, false, 0, List.of(memory));

    var settlement = fresh.settle(delta, T0.plusSeconds(60), 5);
    assertThat(settlement.newlyUnlocked())
        .containsExactly(BondMilestone.FIRST_FIGHT, BondMilestone.HELD_THE_LINE);
    assertThat(settlement.leveledUpTo()).contains(BondLevel.FAMILIAR);
    assertThat(settlement.newlyFormedMemories()).containsExactly(memory);
    assertThat(settlement.updated().level()).isEqualTo(BondLevel.FAMILIAR);
    assertThat(settlement.updated().winsTogether()).isEqualTo(1);
    assertThat(settlement.updated().headlineMemory()).contains(memory);
    assertThat(settlement.updated().draftWeight()).isGreaterThan(0.0);
  }
}
