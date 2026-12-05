package com.shepherdjerred.thestorm.rwf.app;

import static com.shepherdjerred.thestorm.rwf.testing.Samples.ALICE;
import static com.shepherdjerred.thestorm.rwf.testing.Samples.BOB;
import static com.shepherdjerred.thestorm.rwf.testing.Samples.BOT_1;
import static com.shepherdjerred.thestorm.rwf.testing.Samples.BOT_2;
import static com.shepherdjerred.thestorm.rwf.testing.Samples.MATCH;
import static com.shepherdjerred.thestorm.rwf.testing.Samples.T0;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.rwf.app.MatchHeadlines.Headline;
import com.shepherdjerred.thestorm.rwf.domain.combat.AttackType;
import com.shepherdjerred.thestorm.rwf.domain.combat.Attribution;
import com.shepherdjerred.thestorm.rwf.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.rwf.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.rwf.domain.killstreak.Killstreak;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchEffect;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchEvent;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchSnapshot;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchSnapshot.CombatantView;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchSnapshot.PhaseKind;
import com.shepherdjerred.thestorm.rwf.domain.match.Notice;
import com.shepherdjerred.thestorm.rwf.domain.match.NoticeKind;
import com.shepherdjerred.thestorm.rwf.domain.match.Outcome;
import com.shepherdjerred.thestorm.rwf.domain.match.Score;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

final class MatchHeadlinesTest {

  private final MatchHeadlines headlines = new MatchHeadlines();

  private static CombatantView fighter(CombatantId id, String name, TeamColor team) {
    return fighterWithScore(id, name, team, Score.ZERO);
  }

  private static CombatantView fighterWithScore(
      CombatantId id, String name, TeamColor team, Score score) {
    return new CombatantView(id, name, Optional.of(team), Optional.empty(), true, false, score);
  }

  private static CombatantView waiting(CombatantId id, String name) {
    return new CombatantView(id, name, Optional.empty(), Optional.empty(), true, false, Score.ZERO);
  }

  private List<Headline> step(
      PhaseKind phase, Instant now, Optional<Outcome> outcome, CombatantView... combatants) {
    return stepWithEffects(snapshot(phase, now, outcome, List.of(combatants)), List.of());
  }

  private List<Headline> stepWithEffects(MatchSnapshot snap, List<MatchEffect> effects) {
    return headlines.accept(
        new MatchNotification(new MatchEvent.Tick(snap.now(), Map.of()), effects, snap));
  }

  private static MatchSnapshot snapshot(
      PhaseKind phase, Instant now, Optional<Outcome> outcome, List<CombatantView> combatants) {
    return new MatchSnapshot(
        MATCH,
        phase,
        now,
        Optional.of("docks"),
        List.of(TeamColor.RED, TeamColor.BLUE),
        combatants,
        List.of(),
        Optional.empty(),
        outcome,
        Optional.empty(),
        Optional.empty());
  }

  @Test
  void announcesTheFirstHumanIntoAnEmptyLobbyOnce() {
    assertThat(step(PhaseKind.LOBBY, T0, Optional.empty(), waiting(BOT_1, "Rusher"))).isEmpty();
    assertThat(
            step(
                PhaseKind.LOBBY,
                T0,
                Optional.empty(),
                waiting(BOT_1, "Rusher"),
                waiting(ALICE, "Alice")))
        .containsExactly(new Headline.LobbyOpened("Alice"));
    assertThat(
            step(
                PhaseKind.COUNTDOWN,
                T0,
                Optional.empty(),
                waiting(ALICE, "Alice"),
                waiting(BOB, "Bob")))
        .as("a second human joins an open lobby")
        .isEmpty();
  }

  @Test
  void announcesMatchStartAndWinWithHumanWinnersAndLiveTime() {
    var alice = fighter(ALICE, "Alice", TeamColor.RED);
    var bob = fighter(BOB, "Bob", TeamColor.BLUE);
    var bot = fighter(BOT_1, "Rusher", TeamColor.RED);
    step(PhaseKind.LOBBY, T0, Optional.empty(), alice, bob, bot);

    assertThat(step(PhaseKind.LIVE, T0.plusSeconds(10), Optional.empty(), alice, bob, bot))
        .containsExactly(new Headline.Started("docks", List.of("Alice", "Bob")));

    var ended =
        step(
            PhaseKind.ENDED,
            T0.plusSeconds(735),
            Optional.of(new Outcome.Winner(TeamColor.RED)),
            alice,
            bob,
            bot);

    assertThat(ended)
        .containsExactly(
            new Headline.Finished(
                "docks",
                Optional.of(TeamColor.RED),
                List.of("Alice"),
                List.of("Alice", "Bob"),
                Duration.ofSeconds(725),
                List.of(ALICE.uuid(), BOB.uuid())));
    assertThat(
            step(
                PhaseKind.ENDED,
                T0.plusSeconds(736),
                Optional.of(new Outcome.Winner(TeamColor.RED)),
                alice,
                bob))
        .as("announced once per match")
        .isEmpty();
  }

  @Test
  void announcesADrawWithoutWinners() {
    var alice = fighter(ALICE, "Alice", TeamColor.RED);
    step(PhaseKind.LOBBY, T0, Optional.empty(), alice);
    step(PhaseKind.LIVE, T0, Optional.empty(), alice);

    assertThat(step(PhaseKind.ENDED, T0.plusSeconds(42), Optional.of(new Outcome.Draw()), alice))
        .containsExactly(
            new Headline.Finished(
                "docks",
                Optional.empty(),
                List.of(),
                List.of("Alice"),
                Duration.ofSeconds(42),
                List.of(ALICE.uuid())));
  }

  @Test
  void staysQuietForStoppedAndBotsOnlyMatches() {
    var alice = fighter(ALICE, "Alice", TeamColor.RED);
    step(PhaseKind.LOBBY, T0, Optional.empty(), alice);
    step(PhaseKind.LIVE, T0, Optional.empty(), alice);
    assertThat(step(PhaseKind.ENDED, T0, Optional.of(new Outcome.Stopped()), alice)).isEmpty();

    var bot = fighter(BOT_1, "Rusher", TeamColor.BLUE);
    step(PhaseKind.RESETTING, T0, Optional.empty());
    assertThat(step(PhaseKind.LOBBY, T0, Optional.empty(), bot)).isEmpty();
    assertThat(step(PhaseKind.LIVE, T0, Optional.empty(), bot)).isEmpty();
    assertThat(
            step(
                PhaseKind.ENDED,
                T0.plusSeconds(60),
                Optional.of(new Outcome.Winner(TeamColor.BLUE)),
                bot))
        .as("a bots-only showcase")
        .isEmpty();
  }

  @Test
  void announcesHumanInvolvedDeathsOnlyAndSkipsQuitAndBombExplode() {
    var alice = fighter(ALICE, "Alice", TeamColor.RED);
    var bob = fighter(BOB, "Bob", TeamColor.BLUE);
    var bot1 = fighter(BOT_1, "Rusher", TeamColor.RED);
    var bot2 = fighter(BOT_2, "Camper", TeamColor.BLUE);
    var roster = List.of(alice, bob, bot1, bot2);
    step(PhaseKind.LIVE, T0, Optional.empty(), alice, bob, bot1, bot2);

    var live = snapshot(PhaseKind.LIVE, T0.plusSeconds(5), Optional.empty(), roster);
    var effects =
        List.<MatchEffect>of(
            new MatchEffect.Death(BOT_2, Attribution.of(Optional.of(ALICE), AttackType.PROJECTILE)),
            new MatchEffect.Death(BOT_1, Attribution.of(Optional.of(BOT_2), AttackType.MELEE)),
            new MatchEffect.Death(ALICE, Attribution.of(Optional.of(BOT_2), AttackType.MELEE)),
            new MatchEffect.Death(BOB, Attribution.of(Optional.empty(), AttackType.FALL)),
            new MatchEffect.Death(ALICE, Attribution.of(Optional.empty(), AttackType.QUIT)),
            new MatchEffect.Death(BOB, Attribution.of(Optional.empty(), AttackType.BOMB_EXPLODE)));

    assertThat(stepWithEffects(live, effects))
        .containsExactly(
            new Headline.Death(
                AttackType.PROJECTILE.deathMessage(), "Camper", Optional.of("Alice")),
            new Headline.Death(AttackType.MELEE.deathMessage(), "Alice", Optional.of("Camper")),
            new Headline.Death(AttackType.FALL.deathMessage(), "Bob", Optional.empty()));
  }

  @Test
  void announcesHumanKillstreaksAtThreePlusAndIgnoresBots() {
    var alice = fighter(ALICE, "Alice", TeamColor.RED);
    var bot = fighter(BOT_1, "Rusher", TeamColor.BLUE);
    step(PhaseKind.LIVE, T0, Optional.empty(), alice, bot);

    var streak2 =
        snapshot(
            PhaseKind.LIVE,
            T0.plusSeconds(10),
            Optional.empty(),
            List.of(
                fighterWithScore(ALICE, "Alice", TeamColor.RED, new Score(2, 0, 2.0)),
                fighterWithScore(BOT_1, "Rusher", TeamColor.BLUE, new Score(4, 0, 4.0))));
    assertThat(
            stepWithEffects(
                streak2,
                List.of(
                    new MatchEffect.KillstreakEarned(
                        ALICE, new Killstreak.Earned(Killstreak.COMPASS, 2)),
                    new MatchEffect.KillstreakEarned(
                        BOT_1, new Killstreak.Earned(Killstreak.SUPPLY_CRATE, 4)))))
        .as("2-kill human compass and bot streaks stay quiet")
        .isEmpty();

    var streak3 =
        snapshot(
            PhaseKind.LIVE,
            T0.plusSeconds(20),
            Optional.empty(),
            List.of(fighterWithScore(ALICE, "Alice", TeamColor.RED, new Score(3, 0, 3.0)), bot));
    assertThat(stepWithEffects(streak3, List.of()))
        .containsExactly(new Headline.Killstreak("Alice", 3, Optional.empty()));

    var streak4 =
        snapshot(
            PhaseKind.LIVE,
            T0.plusSeconds(30),
            Optional.empty(),
            List.of(fighterWithScore(ALICE, "Alice", TeamColor.RED, new Score(4, 0, 4.0)), bot));
    assertThat(
            stepWithEffects(
                streak4,
                List.of(
                    new MatchEffect.KillstreakEarned(
                        ALICE, new Killstreak.Earned(Killstreak.SUPPLY_CRATE, 4)))))
        .containsExactly(new Headline.Killstreak("Alice", 4, Optional.of("supply crate")));

    assertThat(stepWithEffects(streak4, List.of()))
        .as("repeating the same streak does not double-post")
        .isEmpty();
  }

  @Test
  void announcesHumanBombAndNukePlaysAndSkipsBotOnlyBombs() {
    var alice = fighter(ALICE, "Alice", TeamColor.RED);
    var bob = fighter(BOB, "Bob", TeamColor.BLUE);
    var bot = fighter(BOT_1, "Rusher", TeamColor.RED);
    var roster = List.of(alice, bob, bot);
    step(PhaseKind.LIVE, T0, Optional.empty(), alice, bob, bot);
    var live = snapshot(PhaseKind.LIVE, T0.plusSeconds(10), Optional.empty(), roster);

    // Bot-only arm & explosion with no human victim stays silent.
    assertThat(
            stepWithEffects(
                live,
                List.of(
                    new MatchEffect.Announce(
                        Notice.of(
                            NoticeKind.BOMB_ARMED,
                            Map.of("team", "Red Team", "owner", "Blue Team"))),
                    new MatchEffect.BombArmed("bot-bomb"),
                    new MatchEffect.RecordStat(BOT_1, "Armed"))))
        .isEmpty();
    assertThat(
            stepWithEffects(
                live,
                List.of(
                    new MatchEffect.Explode("bot-bomb", new BlockPos(0, 64, 0)),
                    new MatchEffect.BombRemoved("bot-bomb"),
                    new MatchEffect.Announce(
                        Notice.of(NoticeKind.BOMB_EXPLODED, "team", "Blue Team")),
                    new MatchEffect.Death(
                        BOT_2, Attribution.of(Optional.empty(), AttackType.BOMB_EXPLODE)))))
        .isEmpty();

    // Human-armed bomb announces arm and explosion.
    assertThat(
            stepWithEffects(
                live,
                List.of(
                    new MatchEffect.Announce(
                        Notice.of(
                            NoticeKind.BOMB_ARMED,
                            Map.of("team", "Red Team", "owner", "Blue Team"))),
                    new MatchEffect.BombArmed("human-bomb"),
                    new MatchEffect.RecordStat(ALICE, "Armed"))))
        .containsExactly(new Headline.BombArmed(List.of("Alice"), Optional.of("Blue Team"), false));

    // Human defuses a nuke.
    assertThat(
            stepWithEffects(
                live,
                List.of(
                    new MatchEffect.Announce(
                        Notice.of(
                            NoticeKind.NUKE_DEFUSED,
                            Map.of("team", "Blue Team", "owner", "Red Team"))),
                    new MatchEffect.BombRestored("nuke-1"),
                    new MatchEffect.RecordStat(BOB, "Defused"))))
        .containsExactly(new Headline.BombDefused(List.of("Bob"), Optional.of("Red Team"), true));

    assertThat(
            stepWithEffects(
                live,
                List.of(
                    new MatchEffect.Explode("human-bomb", new BlockPos(1, 64, 1)),
                    new MatchEffect.BombRemoved("human-bomb"),
                    new MatchEffect.Announce(
                        Notice.of(NoticeKind.BOMB_EXPLODED, "team", "Blue Team")))))
        .containsExactly(new Headline.BombExploded("Blue Team", false));

    // Bot-armed bomb that kills a human announces its explosion.
    assertThat(
            stepWithEffects(
                live,
                List.of(
                    new MatchEffect.Explode("bot-bomb-2", new BlockPos(2, 64, 2)),
                    new MatchEffect.BombRemoved("bot-bomb-2"),
                    new MatchEffect.Announce(
                        Notice.of(NoticeKind.NUKE_EXPLODED, "team", "Red Team")),
                    new MatchEffect.Death(
                        BOB, Attribution.of(Optional.empty(), AttackType.BOMB_EXPLODE)))))
        .containsExactly(new Headline.BombExploded("Red Team", true));
  }

  @Test
  void announcesHumanLastManStandingAndOrdersSimultaneousEventsBeforeMatchEnd() {
    var alice = fighter(ALICE, "Alice", TeamColor.RED);
    var bot = fighter(BOT_1, "Rusher", TeamColor.BLUE);
    step(PhaseKind.LIVE, T0, Optional.empty(), alice, bot);

    var live = snapshot(PhaseKind.LIVE, T0.plusSeconds(15), Optional.empty(), List.of(alice, bot));
    assertThat(
            stepWithEffects(
                live,
                List.of(
                    new MatchEffect.Announce(
                        Notice.of(
                            NoticeKind.LAST_MAN_STANDING,
                            Map.of("player", "Rusher", "team", "Blue Team"))),
                    new MatchEffect.Announce(
                        Notice.of(
                            NoticeKind.LAST_MAN_STANDING,
                            Map.of("player", "Alice", "team", "Red Team"))))))
        .containsExactly(new Headline.LastManStanding("Alice", "Red Team"));

    var winning =
        snapshot(
            PhaseKind.ENDED,
            T0.plusSeconds(30),
            Optional.of(new Outcome.Winner(TeamColor.RED)),
            List.of(fighterWithScore(ALICE, "Alice", TeamColor.RED, new Score(3, 0, 3.0)), bot));
    assertThat(
            stepWithEffects(
                winning,
                List.of(
                    new MatchEffect.Death(
                        BOT_1, Attribution.of(Optional.of(ALICE), AttackType.MELEE)))))
        .containsExactly(
            new Headline.Death(AttackType.MELEE.deathMessage(), "Rusher", Optional.of("Alice")),
            new Headline.Killstreak("Alice", 3, Optional.empty()),
            new Headline.Finished(
                "docks",
                Optional.of(TeamColor.RED),
                List.of("Alice"),
                List.of("Alice"),
                Duration.ofSeconds(30),
                List.of(ALICE.uuid())));
  }

  @Test
  void activityCountsHumansInTheLobbyAndTheMatch() {
    var alice = fighter(ALICE, "Alice", TeamColor.RED);
    var bot = fighter(BOT_1, "Rusher", TeamColor.BLUE);

    assertThat(
            MatchHeadlines.activity(snapshot(PhaseKind.LOBBY, T0, Optional.empty(), List.of(bot))))
        .isEmpty();
    assertThat(
            MatchHeadlines.activity(
                snapshot(PhaseKind.COUNTDOWN, T0, Optional.empty(), List.of(alice, bot))))
        .contains("S&D lobby: 1 waiting");
    assertThat(
            MatchHeadlines.activity(
                snapshot(PhaseKind.LIVE, T0, Optional.empty(), List.of(alice, bot))))
        .contains("S&D: 1 playing");
    assertThat(
            MatchHeadlines.activity(
                snapshot(PhaseKind.ENDED, T0, Optional.empty(), List.of(alice))))
        .isEmpty();
  }
}
