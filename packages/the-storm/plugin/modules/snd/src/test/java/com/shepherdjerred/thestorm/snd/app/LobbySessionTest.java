package com.shepherdjerred.thestorm.snd.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.OptionalInt;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class LobbySessionTest {
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final UUID CHARLIE = new UUID(0, 3);

  @Test
  void firstHumanHostsAndOwnershipTransfersInAdmissionOrder() {
    var session = new LobbySession();
    session.sync(List.of(ALICE));
    session.sync(List.of(ALICE, BOB, CHARLIE));
    assertThat(session.host()).contains(ALICE);
    var selected = BotSettings.DEFAULT.withCount(OptionalInt.of(12));
    assertThat(session.select(BOB, selected)).isFalse();
    assertThat(session.select(ALICE, selected)).isTrue();
    session.sync(List.of(BOB, CHARLIE));
    assertThat(session.host()).contains(BOB);
    assertThat(session.selected()).isEqualTo(selected);
    assertThat(session.select(ALICE, BotSettings.DEFAULT)).isFalse();
  }

  @Test
  void lockedRoundKeepsItsDraftAndChangesCarryIntoTheNextOne() {
    var session = new LobbySession();
    session.sync(List.of(ALICE));
    var first = new BotSettings(OptionalInt.of(4), BotDifficulty.EASY);
    assertThat(session.select(ALICE, first)).isTrue();
    session.lock();
    var next = new BotSettings(OptionalInt.of(0), BotDifficulty.HARD);
    assertThat(session.select(ALICE, next)).isTrue();
    session.lock();
    assertThat(session.current()).isEqualTo(first);
    session.sync(List.of(ALICE, BOB));
    session.nextRound();
    assertThat(session.current()).isEqualTo(next);
    assertThat(session.host()).contains(ALICE);
  }

  @Test
  void emptyHumanSessionResetsSettingsAndHost() {
    var session = new LobbySession();
    session.sync(List.of(ALICE));
    assertThat(session.select(ALICE, new BotSettings(OptionalInt.of(8), BotDifficulty.HARD)))
        .isTrue();
    session.lock();
    session.sync(List.of());
    assertThat(session.host()).isEmpty();
    assertThat(session.locked()).isFalse();
    assertThat(session.selected()).isEqualTo(BotSettings.DEFAULT);
    session.sync(List.of(BOB));
    assertThat(session.host()).contains(BOB);
  }

  @Test
  void zeroMeansOffAndFixedCountsExcludeHumansWithoutExceedingCapacity() {
    assertThat(BotSettings.DEFAULT.botsFor(24, 3, 100)).isEqualTo(21);
    assertThat(new BotSettings(OptionalInt.of(0), BotDifficulty.NORMAL).botsFor(24, 3, 100))
        .isZero();
    assertThat(new BotSettings(OptionalInt.of(8), BotDifficulty.NORMAL).botsFor(24, 3, 100))
        .isEqualTo(8);
    assertThat(new BotSettings(OptionalInt.of(100), BotDifficulty.NORMAL).botsFor(24, 3, 100))
        .isEqualTo(97);
    assertThatThrownBy(() -> new BotSettings(OptionalInt.of(-1), BotDifficulty.NORMAL))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void difficultyBandsKeepWeakAndStrongPersonalitiesDistinct() {
    assertThat(BotDifficulty.EASY.skill(0)).isEqualTo(0.15);
    assertThat(BotDifficulty.EASY.skill(1)).isEqualTo(0.40);
    assertThat(BotDifficulty.NORMAL.skill(0)).isEqualTo(0.35);
    assertThat(BotDifficulty.NORMAL.skill(1)).isEqualTo(0.65);
    assertThat(BotDifficulty.HARD.skill(0)).isEqualTo(0.60);
    assertThat(BotDifficulty.HARD.skill(1)).isEqualTo(0.85);
    for (var difficulty : BotDifficulty.values()) {
      assertThat(difficulty.skill(0.2)).isLessThan(difficulty.skill(0.8));
    }
    assertThatThrownBy(() -> BotDifficulty.NORMAL.skill(Double.NaN))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void tiersAreOrderedWeakestFirstAndStayInsideTheSkillRange() {
    assertThat(BotDifficulty.values())
        .containsExactly(
            BotDifficulty.EASY,
            BotDifficulty.NORMAL,
            BotDifficulty.HARD,
            BotDifficulty.EXPERT,
            BotDifficulty.MASTER);
    assertThat(BotDifficulty.EXPERT.skill(0)).isEqualTo(0.75);
    assertThat(BotDifficulty.EXPERT.skill(1)).isEqualTo(0.95);
    assertThat(BotDifficulty.MASTER.skill(0)).isEqualTo(0.90);
    assertThat(BotDifficulty.MASTER.skill(1)).isEqualTo(1.0);
    var all = BotDifficulty.values();
    for (var i = 0; i < all.length; i++) {
      var tier = all[i];
      assertThat(tier.minimum()).as("%s", tier).isBetween(0.0, 1.0).isLessThan(tier.maximum());
      assertThat(tier.maximum()).as("%s", tier).isBetween(0.0, 1.0);
      for (var base = 0.0; base <= 1.0; base += 0.125) {
        assertThat(tier.skill(base)).isBetween(tier.minimum(), tier.maximum());
      }
      if (i > 0) {
        assertThat(tier.minimum()).as("%s", tier).isGreaterThan(all[i - 1].minimum());
        assertThat(tier.maximum()).as("%s", tier).isGreaterThan(all[i - 1].maximum());
      }
    }
  }

  @Test
  void theHostMenuCyclesEveryTierInOrderAndWraps() {
    assertThat(BotDifficulty.EASY.next()).isEqualTo(BotDifficulty.NORMAL);
    assertThat(BotDifficulty.NORMAL.next()).isEqualTo(BotDifficulty.HARD);
    assertThat(BotDifficulty.HARD.next()).isEqualTo(BotDifficulty.EXPERT);
    assertThat(BotDifficulty.EXPERT.next()).isEqualTo(BotDifficulty.MASTER);
    assertThat(BotDifficulty.MASTER.next()).isEqualTo(BotDifficulty.EASY);
    assertThat(BotDifficulty.MASTER.key()).isEqualTo("master");
  }

  @Test
  void aNewSessionDefaultsToHardBots() {
    assertThat(BotSettings.DEFAULT.difficulty()).isEqualTo(BotDifficulty.HARD);
    var session = new LobbySession();
    session.sync(List.of(ALICE));
    session.select(ALICE, BotSettings.DEFAULT.withDifficulty(BotDifficulty.EASY));
    session.sync(List.of());
    assertThat(session.selected().difficulty()).isEqualTo(BotDifficulty.HARD);
  }

  @Test
  void cheatsFreezeAtTheVoteCloseTakeOperatorOverridesAndResetWhenTheLobbyEmpties() {
    var session = new LobbySession();
    session.sync(List.of(ALICE));
    var wallhacks = BotCheats.NONE.with(BotCheats.Cheat.WALLHACKS, true);
    assertThat(session.select(ALICE, BotSettings.DEFAULT.withCheats(wallhacks))).isTrue();
    session.lock();
    session.override(
        session.selected().withCheats(wallhacks.with(BotCheats.Cheat.STAT_BUFFS, true)));
    assertThat(session.current().cheats()).isEqualTo(wallhacks);
    assertThat(session.selected().cheats().keys()).isEqualTo("stat_buffs,wallhacks");
    assertThat(session.selected().difficulty()).isEqualTo(BotDifficulty.HARD);
    session.nextRound();
    assertThat(session.current().cheats().keys()).isEqualTo("stat_buffs,wallhacks");
    session.sync(List.of());
    assertThat(session.selected().cheats()).isEqualTo(BotCheats.NONE);
    assertThat(session.current().cheats()).isEqualTo(BotCheats.NONE);
  }

  @Test
  void eachCheatTogglesOnItsOwn() {
    var cheats = BotCheats.NONE;
    for (var cheat : BotCheats.Cheat.values()) {
      var on = cheats.with(cheat, true);
      assertThat(on.active()).containsExactly(cheat);
      assertThat(on.with(cheat, false)).isEqualTo(BotCheats.NONE);
    }
    assertThat(BotCheats.NONE.any()).isFalse();
    assertThat(BotCheats.NONE.keys()).isEmpty();
  }
}
