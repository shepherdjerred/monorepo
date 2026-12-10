package com.shepherdjerred.thestorm.rwf.domain.match;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.rwf.domain.bomb.Bomb;
import com.shepherdjerred.thestorm.rwf.domain.bomb.BombState;
import com.shepherdjerred.thestorm.rwf.domain.combat.AttackType;
import com.shepherdjerred.thestorm.rwf.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.rwf.testing.Samples;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;
import java.util.random.RandomGenerator;
import org.junit.jupiter.api.Test;

/**
 * Random event streams against a three-team match, checking the invariants that must hold whatever
 * happens: at most one winner, no living member on a defeated team, and an armed bomb always has
 * between one and sixty seconds left.
 */
final class MatchPropertyTest {

  private static final List<CombatantId> PLAYERS =
      List.of(Samples.ALICE, Samples.BOB, Samples.CAROL, Samples.DAVE, Samples.ERIN, Samples.FRANK);
  private static final List<String> BOMBS = List.of("red-1", "blue-1", "green-1");

  @Test
  void invariantsHoldAcrossRandomMatches() {
    for (var seed = 1; seed <= 40; seed++) {
      var random = new SplittableRandom(seed);
      var play = new Play();
      play.start(Samples.threeTeams(), PLAYERS.toArray(CombatantId[]::new));
      for (var step = 0; step < 400 && play.match.phase() instanceof Phase.Live; step++) {
        apply(play, random);
        check(play.match, "seed " + seed + " step " + step);
      }
      drain(play);
      check(play.match, "seed " + seed + " drained");
    }
  }

  /**
   * However players, teams, kits, pins and friendships fall: every player gets a team, pins are
   * honoured, an unpinned match stays balanced, and the deal repeats for a fixed seed.
   */
  @Test
  void teamsStayBalancedAndPinnedWhateverTheFriendships() {
    var teamSets =
        List.of(
            List.of(TeamColor.RED, TeamColor.BLUE),
            List.of(TeamColor.RED, TeamColor.BLUE, TeamColor.GREEN));
    for (var seed = 1; seed <= 300; seed++) {
      var random = new SplittableRandom(seed);
      var teams = teamSets.get(random.nextInt(teamSets.size()));
      var pins = random.nextInt(3) == 0;
      var seats = randomSeats(random, 2 + random.nextInt(15), pins ? teams : List.of());
      var assignment =
          TeamBalancer.assign(seats, teams, Set.of("medic"), new SplittableRandom(seed));
      var where = "seed " + seed;
      assertThat(assignment).as(where).hasSize(seats.size());
      seats.forEach(seat ->
          seat.pinned()
              .ifPresent(pin -> assertThat(assignment.get(seat.id())).as(where).isEqualTo(pin)));
      if (!pins) {
        assertThat(TeamBalancer.balanced(assignment, teams)).as(where).isTrue();
      }
      assertThat(TeamBalancer.assign(seats, teams, Set.of("medic"), new SplittableRandom(seed)))
          .as(where)
          .isEqualTo(assignment);
    }
  }

  /** {@code count} seats with random medics, friendships and, if {@code pinTo} is given, pins. */
  private static List<TeamBalancer.Seat> randomSeats(
      RandomGenerator random, int count, List<TeamColor> pinTo) {
    var ids = new ArrayList<CombatantId>();
    for (var i = 0; i < count; i++) {
      ids.add(new CombatantId.Human(new UUID(3, i)));
    }
    var seats = new ArrayList<TeamBalancer.Seat>();
    for (var i = 0; i < count; i++) {
      var friends = new HashSet<CombatantId>();
      if (random.nextInt(3) == 0) {
        friends.add(ids.get(random.nextInt(count)));
      }
      friends.remove(ids.get(i));
      var kit = random.nextInt(4) == 0 ? Optional.of("medic") : Optional.<String>empty();
      var pin =
          !pinTo.isEmpty() && random.nextInt(4) == 0
              ? Optional.of(pinTo.get(random.nextInt(pinTo.size())))
              : Optional.<TeamColor>empty();
      seats.add(new TeamBalancer.Seat(ids.get(i), kit, pin, friends));
    }
    return seats;
  }

  @Test
  void aLoneFriendGroupThatFitsATeamStaysWhole() {
    for (var seed = 1; seed <= 200; seed++) {
      var random = new SplittableRandom(seed);
      var teams = List.of(TeamColor.RED, TeamColor.BLUE, TeamColor.GREEN);
      var count = 6 + random.nextInt(10);
      var size = 2 + random.nextInt(count / teams.size() - 1);
      var ids = new ArrayList<CombatantId>();
      for (var i = 0; i < count; i++) {
        ids.add(new CombatantId.Human(new UUID(4, i)));
      }
      var group = Set.copyOf(ids.subList(0, size));
      var seats = new ArrayList<TeamBalancer.Seat>();
      for (var i = 0; i < count; i++) {
        var mine = i < size ? group : Set.<CombatantId>of();
        seats.add(new TeamBalancer.Seat(ids.get(i), Optional.empty(), Optional.empty(), mine));
      }
      var assignment = TeamBalancer.assign(seats, teams, Set.of(), new SplittableRandom(seed));
      assertThat(group.stream().map(assignment::get).distinct())
          .as("seed %s, %s of %s", seed, size, count)
          .hasSize(1);
      assertThat(TeamBalancer.balanced(assignment, teams)).isTrue();
    }
  }

  private static void apply(Play play, RandomGenerator random) {
    var roll = random.nextInt(100);
    if (roll < 45) {
      play.tickMillis(250 + random.nextInt(1500));
    } else if (roll < 85) {
      var who = PLAYERS.get(random.nextInt(PLAYERS.size()));
      var bomb = BOMBS.get(random.nextInt(BOMBS.size()));
      attempt(play, new MatchEvent.BombClicked(who, bomb, play.now));
    } else if (roll < 95) {
      var victim = PLAYERS.get(random.nextInt(PLAYERS.size()));
      var killer = PLAYERS.get(random.nextInt(PLAYERS.size()));
      play.ok(new MatchEvent.Died(victim, Optional.of(killer), AttackType.MELEE, play.now));
    } else {
      var who = PLAYERS.get(random.nextInt(PLAYERS.size()));
      attempt(play, new MatchEvent.Leave(who, play.now));
    }
  }

  /** Applies an event the match may legitimately refuse. */
  private static void attempt(Play play, MatchEvent event) {
    switch (play.match.on(event)) {
      case Result.Ok<RwfMatch.Step, MatchError>(var step) -> play.match = step.match();
      case Result.Err<RwfMatch.Step, MatchError> _ -> {}
    }
  }

  /** Ticks until the match is over or the poison has had time to end it. */
  private static void drain(Play play) {
    for (var i = 0; i < 1200 && play.match.phase() instanceof Phase.Live; i++) {
      play.tick(1);
    }
  }

  private static void check(RwfMatch match, String where) {
    switch (match.phase()) {
      case Phase.Live live -> {
        for (var member : match.members()) {
          if (member.alive()) {
            assertThat(live.defeated())
                .as("%s: living %s on a defeated team", where, member.id())
                .doesNotContain(member.team().orElseThrow());
          }
        }
      }
      case Phase.Ended ended ->
          assertThat(
                  ended.outcome().winner().isPresent() || ended.outcome() instanceof Outcome.Draw)
              .as("%s: an ended match has one winner or is a draw", where)
              .isTrue();
      default -> {}
    }
    for (Bomb bomb : match.bombs()) {
      if (bomb.state() instanceof BombState.Armed armed) {
        assertThat(armed.remaining())
            .as("%s: %s", where, bomb.id())
            .isBetween(1, Bomb.FUSE_SECONDS);
      }
    }
  }
}
