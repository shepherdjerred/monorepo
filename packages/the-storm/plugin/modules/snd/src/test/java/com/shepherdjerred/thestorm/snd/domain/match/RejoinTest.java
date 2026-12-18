package com.shepherdjerred.thestorm.snd.domain.match;

import static com.shepherdjerred.thestorm.snd.testing.Samples.ALICE;
import static com.shepherdjerred.thestorm.snd.testing.Samples.BOB;
import static com.shepherdjerred.thestorm.snd.testing.Samples.CAROL;
import static com.shepherdjerred.thestorm.snd.testing.Samples.DAVE;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEffect.CaptureSnapshot;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEffect.Pay;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEffect.Spectate;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEffect.Tell;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEvent.Leave;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEvent.Rejoin;
import com.shepherdjerred.thestorm.snd.testing.Samples;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/**
 * Someone who leaves a live match may come back to the team they left, dead, to watch it out: the
 * forfeit stands, so the payout is what it would have been, and they count as a human again.
 */
final class RejoinTest {

  private final Play play = new Play();

  private static <T extends MatchEffect> List<T> only(List<MatchEffect> effects, Class<T> type) {
    return effects.stream().filter(type::isInstance).map(type::cast).toList();
  }

  private void tickFor(int seconds) {
    for (var i = 0; i < seconds; i++) {
      play.tick(1);
    }
  }

  private long humans() {
    return play.match.members().stream().filter(member -> !member.id().isBot()).count();
  }

  @Test
  void aLeaverComesBackToTheirTeamStillDeadWithTheirForfeit() {
    play.start(Samples.twoTeams(), ALICE, BOB, CAROL, DAVE);
    tickFor(61);
    var reds = play.on(TeamColor.RED);
    var leaver = reds.get(0).id();
    play.died(leaver, Optional.empty());
    play.ok(new Leave(leaver, play.now));
    var left = play.match.departed().getFirst();
    assertThat(humans()).isEqualTo(3);

    var effects = play.ok(new Rejoin(leaver));

    assertThat(play.member(leaver)).isEqualTo(left);
    assertThat(play.member(leaver).team()).contains(TeamColor.RED);
    assertThat(play.member(leaver).alive()).isFalse();
    assertThat(play.member(leaver).forfeited()).isTrue();
    assertThat(play.match.departed()).isEmpty();
    assertThat(humans()).isEqualTo(4);
    assertThat(effects)
        .containsExactly(
            new CaptureSnapshot(leaver),
            new Spectate(leaver, Samples.twoTeams().spectatorPoint()),
            new Tell(List.of(leaver), Notice.of(NoticeKind.REJOINED, "team", "Red Team")));
    assertThat(play.match.phase()).isInstanceOf(Phase.Live.class);
  }

  @Test
  void aRejoinerIsPaidAsTheLeaverTheyWere() {
    play.start(Samples.twoTeams(), ALICE, BOB, CAROL, DAVE);
    tickFor(61);
    var reds = play.on(TeamColor.RED);
    var leaver = reds.get(0).id();
    play.died(leaver, Optional.empty());
    play.ok(new Leave(leaver, play.now));
    play.ok(new Rejoin(leaver));

    var effects = play.died(reds.get(1).id(), Optional.empty());

    var pays = only(effects, Pay.class);
    assertThat(pays).extracting(Pay::id).doesNotContain(leaver);
    assertThat(pays).contains(new Pay(reds.get(1).id(), 1, "LOSE"));
    assertThat(play.match.phase()).isInstanceOf(Phase.Ended.class);
  }

  @Test
  void someoneWhoLeftAliveComesBackDead() {
    play.start(Samples.twoTeams(), ALICE, BOB, CAROL, DAVE);
    var leaver = play.anyOn(TeamColor.BLUE).id();
    play.ok(new Leave(leaver, play.now));

    play.ok(new Rejoin(leaver));

    assertThat(play.member(leaver).alive()).isFalse();
    assertThat(play.member(leaver).forfeited()).isTrue();
    assertThat(play.member(leaver).team()).contains(TeamColor.BLUE);
  }

  @Test
  void leavingAgainDepartsOnce() {
    play.start(Samples.twoTeams(), ALICE, BOB, CAROL, DAVE);
    var leaver = play.anyOn(TeamColor.BLUE).id();
    play.ok(new Leave(leaver, play.now));
    play.ok(new Rejoin(leaver));

    play.ok(new Leave(leaver, play.now));

    assertThat(play.match.departed()).extracting(Combatant::id).containsExactly(leaver);
    assertThat(play.match.member(leaver)).isEmpty();
  }

  @Test
  void onlySomeoneWhoLeftThisMatchMayRejoin() {
    play.start(Samples.twoTeams(), ALICE, BOB, CAROL, DAVE);
    assertThat(play.refused(new Rejoin(Samples.ERIN))).isEqualTo(MatchError.NOT_A_MEMBER);
    assertThat(play.refused(new Rejoin(ALICE))).isEqualTo(MatchError.ALREADY_JOINED);
  }

  @Test
  void nobodyRejoinsAMatchThatHasEnded() {
    play.start(Samples.twoTeams(), ALICE, BOB, CAROL, DAVE);
    var reds = play.on(TeamColor.RED);
    var leaver = reds.get(0).id();
    play.ok(new Leave(leaver, play.now));
    play.died(reds.get(1).id(), Optional.empty());
    assertThat(play.match.phase()).isInstanceOf(Phase.Ended.class);

    assertThat(play.refused(new Rejoin(leaver))).isEqualTo(MatchError.NOT_LIVE);
  }

  @Test
  void nobodyRejoinsAMatchThatIsResetting() {
    play.start(Samples.twoTeams(), ALICE, BOB, CAROL, DAVE);
    var leaver = play.anyOn(TeamColor.RED).id();
    play.ok(new Leave(leaver, play.now));
    play.ok(new MatchEvent.Stop());

    assertThat(play.refused(new Rejoin(leaver))).isEqualTo(MatchError.NOT_LIVE);
  }

  @Test
  void nobodyRejoinsFromTheLobby() {
    play.join(ALICE);
    play.ok(new Leave(ALICE, play.now));

    assertThat(play.refused(new Rejoin(ALICE))).isEqualTo(MatchError.NOT_LIVE);
  }
}
