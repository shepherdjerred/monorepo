package com.shepherdjerred.thestorm.rwf.domain.reward;

import static com.shepherdjerred.thestorm.rwf.testing.Samples.ALICE;
import static com.shepherdjerred.thestorm.rwf.testing.Samples.BOB;
import static com.shepherdjerred.thestorm.rwf.testing.Samples.BOT_1;
import static com.shepherdjerred.thestorm.rwf.testing.Samples.CAROL;
import static com.shepherdjerred.thestorm.rwf.testing.Samples.T0;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.rwf.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.rwf.domain.reward.RewardEligibility.Award;
import com.shepherdjerred.thestorm.rwf.domain.reward.RewardEligibility.Reason;
import com.shepherdjerred.thestorm.rwf.domain.reward.RewardEligibility.Span;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

final class RewardTest {

  private static final Span TEN_MINUTES = new Span(T0, T0.plus(Duration.ofMinutes(10)));
  private static final Duration MINIMUM = Duration.ofMinutes(1);

  /** The rates rwf.yml ships: 10 a win, 4 a loss, 1 a kill up to 5, 2 for AFK, a 0.6 floor. */
  private static final Payout RATES = new Payout(10, 4, 1, 5, 2, 0.6, MINIMUM);

  private static Participation played(CombatantId id, TeamColor team) {
    return scored(id, team, 0);
  }

  private static Participation scored(CombatantId id, TeamColor team, int kills) {
    return new Participation(
        id, team, true, Optional.empty(), Optional.empty(), false, false, kills);
  }

  private static Participation afk(CombatantId id, TeamColor team) {
    return new Participation(id, team, true, Optional.empty(), Optional.empty(), false, true, 0);
  }

  @Nested
  final class Scaling {

    @Test
    void aFullHumanMatchPaysTheBaseAndABotMatchTheFloor() {
      assertThat(RATES.earned(true, 0, 1.0)).isEqualTo(10);
      assertThat(RATES.earned(false, 0, 1.0)).isEqualTo(4);
      assertThat(RATES.earned(true, 0, 0.5)).as("10 × 0.8").isEqualTo(8);
      assertThat(RATES.earned(false, 0, 0.5)).as("4 × 0.8 = 3.2").isEqualTo(3);
      assertThat(RATES.earned(true, 0, 0.0)).as("10 × 0.6").isEqualTo(6);
      assertThat(RATES.earned(false, 0, 0.0)).as("4 × 0.6 = 2.4").isEqualTo(2);
    }

    @Test
    void soloAgainstSeventyOneBotsEarnsSixToElevenAWin() {
      var share = Payout.humanShare(1, 72);

      assertThat(RATES.earned(true, 0, share)).isEqualTo(6);
      assertThat(RATES.earned(true, 3, share)).as("13 × 0.6056 = 7.87").isEqualTo(8);
      assertThat(RATES.earned(true, 8, share)).as("15 × 0.6056 = 9.08").isEqualTo(9);
      assertThat(RATES.earned(false, 0, share)).isEqualTo(2);
      assertThat(RATES.earned(false, 8, share)).as("9 × 0.6056 = 5.45").isEqualTo(5);
    }

    @Test
    void killsPayOneEachUpToTheCapAndAreScaledWithTheBase() {
      assertThat(RATES.earned(true, 3, 1.0)).isEqualTo(13);
      assertThat(RATES.earned(true, 5, 1.0)).isEqualTo(15);
      assertThat(RATES.earned(true, 8, 1.0)).as("capped at 5").isEqualTo(15);
      assertThat(RATES.earned(false, 8, 1.0)).as("capped at 5").isEqualTo(9);
      assertThat(RATES.earned(true, 8, 0.5)).as("15 × 0.8").isEqualTo(12);
      var twoPerKill = new Payout(10, 4, 2, 5, 2, 0.6, MINIMUM);
      assertThat(twoPerKill.earned(true, 3, 1.0))
          .as("the cap is on credits, not kills")
          .isEqualTo(15);
    }

    @Test
    void redWarfaresOwnRatesPayThreeForAWinAndNothingPerKill() {
      assertThat(Payout.RED_WARFARE.earned(true, 0, 1.0)).isEqualTo(3);
      assertThat(Payout.RED_WARFARE.earned(true, 8, 1.0)).isEqualTo(3);
      assertThat(Payout.RED_WARFARE.earned(true, 0, 0.0)).isEqualTo(1);
      assertThat(Payout.RED_WARFARE.earned(false, 0, 0.0)).isZero();
    }

    @Test
    void theHumanShareIsAFraction() {
      assertThat(Payout.humanShare(2, 4)).isEqualTo(0.5);
      assertThatThrownBy(() -> Payout.humanShare(5, 4))
          .isInstanceOf(IllegalArgumentException.class);
      assertThatThrownBy(() -> RATES.scale(3, 1.5)).isInstanceOf(IllegalArgumentException.class);
      assertThatThrownBy(() -> RATES.earned(true, -1, 1.0))
          .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void ratesRefuseNegativesAndAFloorOutsideZeroToOne() {
      assertThatThrownBy(() -> new Payout(-1, 4, 1, 5, 2, 0.6, MINIMUM))
          .isInstanceOf(IllegalArgumentException.class);
      assertThatThrownBy(() -> new Payout(10, 4, 1, -5, 2, 0.6, MINIMUM))
          .isInstanceOf(IllegalArgumentException.class);
      assertThatThrownBy(() -> new Payout(10, 4, 1, 5, 2, 1.5, MINIMUM))
          .isInstanceOf(IllegalArgumentException.class);
      assertThatThrownBy(() -> new Payout(10, 4, 1, 5, 2, 0.6, Duration.ofSeconds(-1)))
          .isInstanceOf(IllegalArgumentException.class);
    }
  }

  @Nested
  final class Eligibility {

    @Test
    void stayingToTheEndOrDyingFirstIsEligible() {
      var stayed = played(ALICE, TeamColor.RED);
      var died =
          new Participation(
              BOB,
              TeamColor.RED,
              true,
              Optional.of(T0.plusSeconds(100)),
              Optional.empty(),
              false,
              false,
              0);
      var diedThenLeft =
          new Participation(
              CAROL,
              TeamColor.RED,
              true,
              Optional.of(T0.plusSeconds(100)),
              Optional.of(T0.plusSeconds(200)),
              false,
              false,
              0);

      for (var participant : List.of(stayed, died, diedThenLeft)) {
        assertThat(RewardEligibility.eligible(participant, TEN_MINUTES, MINIMUM)).isTrue();
      }
    }

    @Test
    void leavingAliveForfeitingBotsAndLateComersAreNot() {
      var leftAlive =
          new Participation(
              ALICE,
              TeamColor.RED,
              true,
              Optional.empty(),
              Optional.of(T0.plusSeconds(50)),
              false,
              false,
              0);
      var forfeited =
          new Participation(
              BOB, TeamColor.RED, true, Optional.empty(), Optional.empty(), true, false, 0);
      var bot = played(BOT_1, TeamColor.RED);
      var late =
          new Participation(
              CAROL, TeamColor.RED, false, Optional.empty(), Optional.empty(), false, false, 0);

      for (var participant : List.of(leftAlive, forfeited, bot, late)) {
        assertThat(RewardEligibility.eligible(participant, TEN_MINUTES, MINIMUM)).isFalse();
      }
    }

    @Test
    void aMatchShorterThanTheMinimumPaysNobody() {
      var brief = new Span(T0, T0.plusSeconds(59));

      assertThat(RewardEligibility.eligible(played(ALICE, TeamColor.RED), brief, MINIMUM))
          .isFalse();
      assertThat(
              RewardEligibility.settle(
                  List.of(played(ALICE, TeamColor.RED)), Optional.of(TeamColor.RED), brief, RATES))
          .isEmpty();
    }

    @Test
    void settlementPaysTheBasePlusCappedKillsScaledByTheHumanShare() {
      var roster =
          List.of(
              scored(ALICE, TeamColor.RED, 2),
              played(BOB, TeamColor.BLUE),
              scored(BOT_1, TeamColor.BLUE, 4),
              scored(CAROL, TeamColor.BLUE, 9));

      var awards = RewardEligibility.settle(roster, Optional.of(TeamColor.RED), TEN_MINUTES, RATES);

      // Three of four combatants are human, so each total is scaled by 0.6 + 0.4 × 0.75 = 0.9:
      // (10 + 2) × 0.9 = 10.8 → 11; 4 × 0.9 = 3.6 → 4; (4 + 5, capped) × 0.9 = 8.1 → 8. The bot's
      // kills pay nobody.
      assertThat(awards)
          .containsExactly(
              new Award(roster.get(0), Reason.WIN, 11),
              new Award(roster.get(1), Reason.LOSE, 4),
              new Award(roster.get(3), Reason.LOSE, 8));
    }

    @Test
    void aDrawPaysEveryoneTheLosersShare() {
      var roster = List.of(played(ALICE, TeamColor.RED), played(BOB, TeamColor.BLUE));

      var awards = RewardEligibility.settle(roster, Optional.empty(), TEN_MINUTES, RATES);

      assertThat(awards).extracting(Award::reason).containsOnly(Reason.LOSE);
      assertThat(awards).extracting(Award::credits).containsOnly(4L);
    }

    @Test
    void anAfkPlayerLosesTwoCreditsAndIsNotPaidEvenOnTheWinningTeam() {
      var roster =
          List.of(
              afk(ALICE, TeamColor.RED), played(BOB, TeamColor.RED), afk(CAROL, TeamColor.BLUE));

      var awards = RewardEligibility.settle(roster, Optional.of(TeamColor.RED), TEN_MINUTES, RATES);

      assertThat(awards)
          .containsExactly(
              new Award(roster.get(0), Reason.AFK, -2),
              new Award(roster.get(1), Reason.WIN, 10),
              new Award(roster.get(2), Reason.AFK, -2));
    }

    @Test
    void theAfkPenaltyIsNotScaledByBots() {
      var roster = List.of(afk(ALICE, TeamColor.RED), played(BOT_1, TeamColor.BLUE));

      assertThat(RewardEligibility.settle(roster, Optional.empty(), TEN_MINUTES, RATES))
          .containsExactly(new Award(roster.get(0), Reason.AFK, -2));
    }

    @Test
    void aForfeitOrAShortMatchChargesNoAfkPenalty() {
      var quit =
          new Participation(
              ALICE, TeamColor.RED, true, Optional.empty(), Optional.empty(), true, true, 0);
      var brief = new Span(T0, T0.plusSeconds(59));

      assertThat(RewardEligibility.settle(List.of(quit), Optional.empty(), TEN_MINUTES, RATES))
          .isEmpty();
      assertThat(
              RewardEligibility.settle(
                  List.of(afk(BOB, TeamColor.RED)), Optional.empty(), brief, RATES))
          .isEmpty();
    }

    @Test
    void anAwardPaysOrTakesForAfkOnly() {
      var alice = played(ALICE, TeamColor.RED);
      assertThatThrownBy(() -> new Award(alice, Reason.WIN, -1))
          .isInstanceOf(IllegalArgumentException.class);
      assertThatThrownBy(() -> new Award(alice, Reason.AFK, 2))
          .isInstanceOf(IllegalArgumentException.class);
      assertThatThrownBy(() -> new Award(alice, Reason.LOSE, 0))
          .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void aSpanCannotRunBackwards() {
      assertThatThrownBy(() -> new Span(T0, Instant.EPOCH))
          .isInstanceOf(IllegalArgumentException.class);
    }
  }
}
