package com.shepherdjerred.thestorm.arena.domain.duel;

import static com.shepherdjerred.thestorm.arena.testing.Samples.ALICE;
import static com.shepherdjerred.thestorm.arena.testing.Samples.BOB;
import static com.shepherdjerred.thestorm.arena.testing.Samples.CAROL;
import static com.shepherdjerred.thestorm.arena.testing.Samples.DAVE;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Gear;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Phase;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Size;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Team;
import org.junit.jupiter.api.Test;

final class DuelTest {
  @Test
  void lobbyEnforcesDistinctPlayersAndBalancedTeams() {
    var duel = new Duel(ALICE, Size.TWO, Gear.BYO);
    assertThat(duel.host()).isEqualTo(ALICE);
    assertThat(duel.gear()).isEqualTo(Gear.BYO);
    assertThat(duel.size()).isEqualTo(Size.TWO);
    assertThat(duel.players()).containsEntry(ALICE, Team.RED);
    assertThat(duel.join(ALICE, Team.RED)).isFalse();
    assertThat(duel.join(BOB, Team.BLUE)).isTrue();
    assertThat(duel.join(CAROL, Team.BLUE)).isTrue();
    assertThat(duel.join(DAVE, Team.BLUE)).isFalse();
    assertThat(duel.phase()).isEqualTo(Phase.LOBBY);
    assertThat(duel.leave(BOB)).isTrue();
    assertThat(duel.join(DAVE, Team.BLUE)).isTrue();
    assertThat(duel.join(BOB, Team.RED)).isTrue();
    assertThat(duel.players().keySet()).containsExactly(ALICE, CAROL, DAVE, BOB);
    assertThat(duel.phase()).isEqualTo(Phase.LOBBY);
    assertThat(duel.join(BOB, Team.BLUE)).isFalse();
    assertThat(duel.players()).containsEntry(BOB, Team.RED);
  }

  @Test
  void privateLobbyGatesNewArrivalsButAllowsSeatedPlayersToSwitch() {
    var duel = new Duel(ALICE, Size.TWO, Gear.BYO);
    duel.join(BOB, Team.BLUE);
    assertThat(duel.configure(duel.rules().with("visibility", "private"))).isTrue();
    assertThat(duel.join(CAROL, Team.RED)).isFalse();
    assertThat(duel.invited(CAROL)).isFalse();
    assertThat(duel.invite(CAROL)).isTrue();
    assertThat(duel.invited(CAROL)).isTrue();
    assertThat(duel.join(BOB, Team.RED)).isTrue();
    assertThat(duel.join(ALICE, Team.BLUE)).isTrue();
    assertThat(duel.join(CAROL, Team.RED)).isTrue();
    assertThat(duel.leave(BOB)).isTrue();
    assertThat(duel.join(BOB, Team.RED)).isFalse();
  }

  @Test
  void rosterOrRuleChangesRequireFreshConsentAndRejectedEditsKeepExistingConsent() {
    var duel = new Duel(ALICE, Size.TWO, Gear.FAIR);
    duel.ready(ALICE);
    assertThat(duel.isReady(ALICE)).isTrue();
    duel.join(BOB, Team.RED);
    assertThat(duel.isReady(ALICE)).isFalse();
    duel.ready(ALICE);
    assertThat(duel.configure(duel.rules().with("size", "1v1"))).isFalse();
    assertThat(duel.isReady(ALICE)).isTrue();
    assertThat(duel.size()).isEqualTo(Size.TWO);
    duel.join(BOB, Team.BLUE);
    assertThat(duel.isReady(ALICE)).isFalse();
    duel.ready(ALICE);
    assertThat(duel.configure(duel.rules().with("size", "1v1"))).isTrue();
    assertThat(duel.isReady(ALICE)).isFalse();
    duel.ready(ALICE);
    assertThat(duel.leave(BOB)).isTrue();
    assertThat(duel.isReady(ALICE)).isFalse();
  }

  @Test
  void onlyHostDepartureClosesAnOpenLobby() {
    var duel = new Duel(ALICE, Size.TWO, Gear.FAIR);
    duel.join(BOB, Team.BLUE);
    assertThat(duel.leave(CAROL)).isFalse();
    assertThat(duel.leave(ALICE)).isTrue();
    assertThat(duel.phase()).isEqualTo(Phase.FINISHED);
    assertThat(duel.players().keySet()).containsExactly(BOB);
    assertThat(duel.winner()).isEmpty();
    assertThat(duel.join(CAROL, Team.RED)).isFalse();
  }

  @Test
  void everyoneMustBeReadyBeforePreparationAndCountdownProtectsBothSides() {
    var duel = new Duel(ALICE, Size.ONE, Gear.FAIR);
    assertThat(duel.ready(ALICE)).isFalse();
    assertThat(duel.join(BOB, Team.RED)).isFalse();
    assertThat(duel.join(BOB, Team.BLUE)).isTrue();
    assertThat(duel.ready(BOB)).isFalse();
    assertThat(duel.ready(BOB)).isFalse();
    assertThat(duel.unready(BOB)).isTrue();
    assertThat(duel.isReady(BOB)).isFalse();
    assertThat(duel.ready(CAROL)).isFalse();
    assertThat(duel.canHit(ALICE, BOB)).isFalse();
    assertThat(duel.ready(ALICE)).isFalse();
    assertThat(duel.ready(BOB)).isTrue();
    assertThat(duel.phase()).isEqualTo(Phase.PREPARING);
    assertThat(duel.unready(BOB)).isFalse();
    assertThat(duel.configure(duel.rules().with("wins", "3"))).isFalse();
    assertThat(duel.invite(CAROL)).isFalse();
    duel.fight();
    assertThat(duel.phase()).isEqualTo(Phase.PREPARING);
    duel.countdown();
    assertThat(duel.phase()).isEqualTo(Phase.COUNTDOWN);
    assertThat(duel.canHit(ALICE, BOB)).isFalse();
    duel.fight();
    assertThat(duel.canHit(BOB, ALICE)).isTrue();
    assertThat(duel.canHit(ALICE, BOB)).isTrue();
    assertThat(duel.canHit(ALICE, ALICE)).isFalse();
    assertThat(duel.canHit(ALICE, CAROL)).isFalse();
    assertThat(duel.canHit(CAROL, BOB)).isFalse();
    duel.leave(BOB);
    assertThat(duel.winner()).contains(Team.RED);
  }

  @Test
  void departureDuringPreparationCancelsEvenWhenLateCallbacksArrive() {
    var duel = new Duel(ALICE, Size.ONE, Gear.BYO);
    duel.join(BOB, Team.BLUE);
    duel.ready(ALICE);
    duel.ready(BOB);
    var roster = duel.players();
    assertThat(duel.leave(BOB)).isTrue();
    assertThat(roster.keySet()).containsExactly(ALICE, BOB);
    assertThat(duel.players().keySet()).containsExactly(ALICE);
    assertThat(duel.ready(BOB)).isFalse();
    duel.countdown();
    duel.fight();
    assertThat(duel.phase()).isEqualTo(Phase.FINISHED);
    assertThat(duel.winner()).isEmpty();
  }

  @Test
  void fallenHostCannotHitRejoinOrEndTheFightWhileTeammateLives() {
    var duel = prepared(DuelRules.defaults(Size.TWO, Gear.BYO));
    duel.fight();
    assertThat(duel.canHit(ALICE, CAROL)).isFalse();
    assertThat(duel.canHit(DAVE, BOB)).isFalse();
    assertThat(duel.leave(ALICE)).isTrue();
    assertThat(duel.join(ALICE, Team.RED)).isFalse();
    assertThat(duel.canHit(ALICE, BOB)).isFalse();
    assertThat(duel.canHit(CAROL, BOB)).isTrue();
    assertThat(duel.phase()).isEqualTo(Phase.FIGHTING);
    assertThat(duel.leave(CAROL)).isTrue();
    assertThat(duel.phase()).isEqualTo(Phase.FINISHED);
    assertThat(duel.leave(DAVE)).isFalse();
    assertThat(duel.winner()).contains(Team.BLUE);
    assertThat(duel.players().keySet()).containsExactly(BOB, DAVE);
  }

  @Test
  void countdownForfeitAwardsTheMatchRegardlessOfTargetScore() {
    var duel = prepared(DuelRules.defaults(Size.ONE, Gear.FAIR).with("wins", "3"));
    assertThat(duel.leave(ALICE)).isTrue();
    assertThat(duel.phase()).isEqualTo(Phase.FINISHED);
    assertThat(duel.winner()).contains(Team.BLUE);
    assertThat(duel.score(Team.BLUE)).isZero();
  }

  @Test
  void defeatBlocksHitsUntilRespawnAndRepeatedDefeatCannotSpendAnotherLife() {
    var rules =
        DuelRules.defaults(Size.TWO, Gear.BYO).with("lives", "2").with("friendlyfire", "on");
    var duel = prepared(rules);
    duel.fight();
    assertThat(duel.canHit(ALICE, CAROL)).isTrue();
    assertThat(duel.canHit(ALICE, ALICE)).isFalse();
    duel.defeat(ALICE);
    duel.defeat(ALICE);
    assertThat(duel.lives(ALICE)).isOne();
    assertThat(duel.canHit(ALICE, BOB)).isFalse();
    assertThat(duel.canHit(CAROL, ALICE)).isFalse();
    duel.leave(CAROL);
    assertThat(duel.phase()).isEqualTo(Phase.FIGHTING);
    assertThat(duel.respawn(ALICE)).isTrue();
    assertThat(duel.respawn(ALICE)).isFalse();
    assertThat(duel.canHit(ALICE, BOB)).isTrue();
    duel.defeat(ALICE);
    assertThat(duel.winner()).contains(Team.BLUE);
    assertThat(duel.lives(ALICE)).isZero();
    assertThat(duel.respawn(ALICE)).isFalse();
  }

  @Test
  void leavingAnEliminatedTeammateConcedesTheRoundAndDoesNotRejoinNextRound() {
    var duel = prepared(DuelRules.defaults(Size.TWO, Gear.FAIR).with("wins", "2"));
    duel.fight();
    duel.defeat(ALICE);
    assertThat(duel.contains(ALICE)).isTrue();
    assertThat(duel.alive(ALICE)).isFalse();
    assertThat(duel.respawn(ALICE)).isFalse();
    assertThat(duel.score(Team.BLUE)).isZero();
    duel.leave(CAROL);
    assertThat(duel.score(Team.BLUE)).isOne();
    assertThat(duel.phase()).isEqualTo(Phase.COUNTDOWN);
    assertThat(duel.round()).isEqualTo(2);
    assertThat(duel.lives(ALICE)).isOne();
    assertThat(duel.lives(CAROL)).isZero();
    duel.fight();
    assertThat(duel.alive(ALICE)).isTrue();
    assertThat(duel.contains(CAROL)).isFalse();
    duel.defeat(ALICE);
    assertThat(duel.score(Team.BLUE)).isEqualTo(2);
    assertThat(duel.winner()).contains(Team.BLUE);
  }

  @Test
  void pendingRespawnsExpireOnTimeoutAndCannotAffectNewRounds() {
    var duel = prepared(DuelRules.defaults(Size.ONE, Gear.FAIR).with("lives", "2"));
    duel.fight();
    duel.defeat(BOB);
    duel.timeout();
    duel.timeout();
    assertThat(duel.round()).isEqualTo(2);
    assertThat(duel.lives(BOB)).isEqualTo(2);
    duel.fight();
    assertThat(duel.respawn(BOB)).isFalse();
    assertThat(duel.canHit(ALICE, BOB)).isTrue();
  }

  @Test
  void onlyConsecutiveDrawsCountTowardTheLimit() {
    var duel = prepared(DuelRules.defaults(Size.ONE, Gear.FAIR).with("wins", "2"));
    duel.fight();
    duel.timeout();
    duel.fight();
    duel.defeat(BOB);
    assertThat(duel.score(Team.RED)).isOne();
    for (var draw = 1; draw <= 3; draw++) {
      assertThat(duel.phase()).isEqualTo(Phase.COUNTDOWN);
      duel.fight();
      duel.timeout();
    }
    assertThat(duel.phase()).isEqualTo(Phase.FINISHED);
    assertThat(duel.round()).isEqualTo(5);
    assertThat(duel.score(Team.RED)).isOne();
    assertThat(duel.score(Team.BLUE)).isZero();
    assertThat(duel.winner()).isEmpty();
  }

  @Test
  void cancellationEndsCombatWithoutAWinningTeam() {
    var duel = prepared(DuelRules.defaults(Size.ONE, Gear.FAIR));
    duel.fight();
    duel.cancel();
    assertThat(duel.phase()).isEqualTo(Phase.FINISHED);
    assertThat(duel.canHit(ALICE, BOB)).isFalse();
    assertThat(duel.winner()).isEmpty();
    assertThat(duel.players().keySet()).containsExactly(ALICE, BOB);
  }

  private static Duel prepared(DuelRules rules) {
    var duel = new Duel(ALICE, rules);
    duel.join(BOB, Team.BLUE);
    if (rules.size() == Size.TWO) {
      duel.join(CAROL, Team.RED);
      duel.join(DAVE, Team.BLUE);
    }
    duel.players().keySet().forEach(duel::ready);
    duel.countdown();
    return duel;
  }
}
