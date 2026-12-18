package com.shepherdjerred.thestorm.snd.app;

import static com.shepherdjerred.thestorm.snd.testing.Samples.ALICE;
import static com.shepherdjerred.thestorm.snd.testing.Samples.BOB;
import static com.shepherdjerred.thestorm.snd.testing.Samples.T0;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.snd.app.MatchRestart.Refusal;
import com.shepherdjerred.thestorm.snd.app.MatchRestart.Requester;
import com.shepherdjerred.thestorm.snd.domain.combat.AttackType;
import com.shepherdjerred.thestorm.snd.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.snd.domain.match.Ballot;
import com.shepherdjerred.thestorm.snd.domain.match.MatchError;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEvent;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSettings;
import com.shepherdjerred.thestorm.snd.domain.match.Phase;
import com.shepherdjerred.thestorm.snd.domain.match.SndMatch;
import com.shepherdjerred.thestorm.snd.testing.Samples;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * A new match may be started only with the feature on, while a match is being fought, and once no
 * human is left fighting; only the fallen and the watchers may ask.
 */
final class MatchRestartTest {

  private static final List<CombatantId.Bot> BOTS =
      List.of(
          Samples.BOT_1,
          Samples.BOT_2,
          new CombatantId.Bot("sniper", UUID.fromString("00000000-0000-0000-0000-0000000000b3")));

  private static SndMatch ok(SndMatch match, MatchEvent event) {
    return switch (match.on(event)) {
      case Result.Ok<SndMatch.Step, MatchError>(var step) -> step.match();
      case Result.Err<SndMatch.Step, MatchError>(var error) ->
          throw new AssertionError(event + " was refused: " + error);
    };
  }

  /** Alice and three bots in the lobby, with the two-team map on the ballot. */
  private static SndMatch lobby(MatchSettings settings) {
    var match = SndMatch.open(settings, Samples.MATCH, Samples.SEED);
    match = ok(match, new MatchEvent.Join(ALICE, "Alice", T0));
    for (var bot : BOTS) {
      match = ok(match, new MatchEvent.Join(bot, bot.personalityId(), T0));
    }
    var map = Samples.twoTeams();
    return ok(
        match,
        new MatchEvent.BallotOpened(
            List.of(new Ballot.Candidate(map.id(), map.name(), map.author()))));
  }

  /** Alice and three bots fighting two against two on the two-team map. */
  private static SndMatch live() {
    var match = ok(lobby(MatchSettings.RED_WARFARE), new MatchEvent.ForceStart(T0));
    if (!(match.phase() instanceof Phase.Live)) {
      match = ok(match, new MatchEvent.MapReady(Samples.twoTeams(), T0));
    }
    assertThat(match.phase()).isInstanceOf(Phase.Live.class);
    return match;
  }

  private static SndMatch aliceDead(SndMatch match) {
    return ok(match, new MatchEvent.Died(ALICE, Optional.empty(), AttackType.MELEE, T0));
  }

  @Test
  void theFallenAndTheWatchersMayStartANewMatchOnceNoHumanIsLeftFighting() {
    var match = aliceDead(live());

    assertThat(match.phase()).isInstanceOf(Phase.Live.class);
    assertThat(MatchRestart.offered(true, false, match)).isEmpty();
    assertThat(MatchRestart.requester(match, ALICE, false)).isEqualTo(Requester.FALLEN);
    assertThat(MatchRestart.check(true, false, match, Requester.FALLEN)).isEmpty();
    assertThat(MatchRestart.requester(match, BOB, true)).isEqualTo(Requester.WATCHER);
    assertThat(MatchRestart.check(true, false, match, Requester.WATCHER)).isEmpty();
  }

  @Test
  void aLivingHumanKeepsTheMatchGoing() {
    var match = live();

    assertThat(MatchRestart.offered(true, false, match)).contains(Refusal.HUMAN_FIGHTING);
    assertThat(MatchRestart.check(true, false, match, Requester.WATCHER))
        .contains(Refusal.HUMAN_FIGHTING);
    assertThat(MatchRestart.requester(match, ALICE, false)).isEqualTo(Requester.OTHER);
  }

  @Test
  void theFlagOffOffersNothing() {
    var match = aliceDead(live());

    assertThat(MatchRestart.offered(false, false, match)).contains(Refusal.DISABLED);
    assertThat(MatchRestart.check(false, false, match, Requester.FALLEN))
        .contains(Refusal.DISABLED);
  }

  @Test
  void theLobbyHasNothingToRestart() {
    var match = lobby(MatchSettings.RED_WARFARE);

    assertThat(MatchRestart.offered(true, false, match)).contains(Refusal.NOT_UNDER_WAY);
    assertThat(MatchRestart.check(true, false, match, Requester.WATCHER))
        .contains(Refusal.NOT_UNDER_WAY);
  }

  @Test
  void anEndedMatchHasNothingToRestart() {
    var match = aliceDead(live());
    for (var bot : BOTS) {
      if (match.phase() instanceof Phase.Live) {
        match = ok(match, new MatchEvent.Died(bot, Optional.empty(), AttackType.MELEE, T0));
      }
    }

    assertThat(match.phase()).isInstanceOf(Phase.Ended.class);
    assertThat(MatchRestart.offered(true, false, match)).contains(Refusal.NOT_UNDER_WAY);
  }

  @Test
  void aShowcasePlaysOn() {
    var match = aliceDead(live());

    assertThat(MatchRestart.offered(true, true, match)).contains(Refusal.SHOWCASE);
  }

  @Test
  void onlyTheFallenAndTheWatchersMayAsk() {
    var match = aliceDead(live());

    assertThat(MatchRestart.requester(match, BOB, false)).isEqualTo(Requester.OTHER);
    assertThat(MatchRestart.check(true, false, match, Requester.OTHER)).contains(Refusal.NOT_OUT);
  }

  @Test
  void aLeaverWhoComesBackDeadStillLeavesTheOfferOpen() {
    var match = ok(live(), new MatchEvent.Leave(ALICE, T0));
    assertThat(MatchRestart.offered(true, false, match)).isEmpty();

    match = ok(match, new MatchEvent.Rejoin(ALICE));

    assertThat(MatchRestart.requester(match, ALICE, false)).isEqualTo(Requester.FALLEN);
    assertThat(MatchRestart.offered(true, false, match)).isEmpty();
  }

  @Test
  void aFreezeWithNoHumanLeftOffersANewMatch() {
    var flow =
        MatchSettings.RED_WARFARE.withFlow(
            Duration.ofSeconds(20), Duration.ofSeconds(10), Duration.ofSeconds(5), true);
    var match = ok(lobby(flow), new MatchEvent.Tick(T0, Map.of()));
    var later = T0.plusSeconds(91);
    match = ok(match, new MatchEvent.Tick(later, Map.of()));
    match = ok(match, new MatchEvent.MapReady(Samples.twoTeams(), later));
    later = later.plusSeconds(11);
    match = ok(match, new MatchEvent.Tick(later, Map.of()));
    assertThat(match.phase()).isInstanceOf(Phase.Freeze.class);
    assertThat(MatchRestart.offered(true, false, match)).contains(Refusal.HUMAN_FIGHTING);

    match = ok(match, new MatchEvent.Leave(ALICE, later));

    assertThat(match.phase()).isInstanceOf(Phase.Freeze.class);
    assertThat(MatchRestart.offered(true, false, match)).isEmpty();
  }
}
