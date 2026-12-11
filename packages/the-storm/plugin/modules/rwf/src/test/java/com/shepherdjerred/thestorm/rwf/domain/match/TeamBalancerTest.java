package com.shepherdjerred.thestorm.rwf.domain.match;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.rwf.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class TeamBalancerTest {

  private static final List<TeamColor> TWO = List.of(TeamColor.RED, TeamColor.BLUE);
  private static final List<TeamColor> THREE =
      List.of(TeamColor.RED, TeamColor.BLUE, TeamColor.GREEN);
  private static final int SEEDS = 200;

  /** {@code count} players named p0, p1, ... in join order. */
  private static List<CombatantId> players(int count) {
    var ids = new ArrayList<CombatantId>();
    for (var i = 0; i < count; i++) {
      ids.add(new CombatantId.Human(new UUID(1, i)));
    }
    return ids;
  }

  /** A seat for {@code id} with no kit, no pin, and these friends. */
  private static TeamBalancer.Seat seat(CombatantId id, CombatantId... friends) {
    return new TeamBalancer.Seat(id, Optional.empty(), Optional.empty(), Set.of(friends));
  }

  private static TeamBalancer.Seat kitted(String kit, CombatantId id, CombatantId... friends) {
    return new TeamBalancer.Seat(id, Optional.of(kit), Optional.empty(), Set.of(friends));
  }

  private static TeamBalancer.Seat pinned(TeamColor team, CombatantId id, CombatantId... friends) {
    return new TeamBalancer.Seat(id, Optional.empty(), Optional.of(team), Set.of(friends));
  }

  private static Map<CombatantId, TeamColor> deal(
      List<TeamBalancer.Seat> seats, List<TeamColor> teams, long seed) {
    return TeamBalancer.assign(seats, teams, Set.of("medic"), new SplittableRandom(seed));
  }

  private static void sameTeam(Map<CombatantId, TeamColor> assignment, CombatantId... ids) {
    var teams = Arrays.stream(ids).map(assignment::get).distinct().toList();
    assertThat(teams).as("%s on one team", List.of(ids)).hasSize(1);
  }

  @Test
  void friendsLandOnTheSameTeamWhateverTheSeed() {
    var p = players(8);
    var seats = new ArrayList<TeamBalancer.Seat>();
    for (var i = 0; i < p.size(); i++) {
      seats.add(seat(p.get(i), i == 0 ? new CombatantId[] {p.get(5)} : new CombatantId[0]));
    }
    seats.set(2, seat(p.get(2), p.get(7)));
    for (var seed = 0; seed < SEEDS; seed++) {
      var assignment = deal(seats, TWO, seed);
      sameTeam(assignment, p.get(0), p.get(5));
      sameTeam(assignment, p.get(2), p.get(7));
      assertThat(TeamBalancer.balanced(assignment, TWO)).as("seed %s", seed).isTrue();
    }
  }

  @Test
  void friendshipRecordedOnEitherSideGroupsThem() {
    var p = players(4);
    var seats = List.of(seat(p.get(0)), seat(p.get(1)), seat(p.get(2), p.get(0)), seat(p.get(3)));
    for (var seed = 0; seed < SEEDS; seed++) {
      sameTeam(deal(seats, TWO, seed), p.get(0), p.get(2));
    }
  }

  @Test
  void aChainOfFriendsIsOneGroup() {
    var p = players(6);
    var seats =
        List.of(
            seat(p.get(0), p.get(1)),
            seat(p.get(1), p.get(2)),
            seat(p.get(2)),
            seat(p.get(3)),
            seat(p.get(4)),
            seat(p.get(5)));
    for (var seed = 0; seed < SEEDS; seed++) {
      sameTeam(deal(seats, TWO, seed), p.get(0), p.get(1), p.get(2));
    }
  }

  @Test
  void friendsWhoAreNotInTheMatchAreIgnored() {
    var p = players(4);
    var stranger = new CombatantId.Human(new UUID(2, 0));
    var seats = new ArrayList<TeamBalancer.Seat>();
    seats.add(seat(p.get(0), stranger));
    p.stream().skip(1).forEach(id -> seats.add(seat(id)));
    for (var seed = 0; seed < SEEDS; seed++) {
      var assignment = deal(seats, TWO, seed);
      assertThat(assignment).doesNotContainKey(stranger);
      assertThat(TeamBalancer.balanced(assignment, TWO)).isTrue();
    }
  }

  @Test
  void aGroupLargerThanATeamMayHoldIsSplitButStaysAsWholeAsPossible() {
    var p = players(8);
    var seats = new ArrayList<TeamBalancer.Seat>();
    seats.add(seat(p.get(0), p.get(1), p.get(2), p.get(3), p.get(4), p.get(5)));
    p.stream().skip(1).forEach(id -> seats.add(seat(id)));
    for (var seed = 0; seed < SEEDS; seed++) {
      var assignment = deal(seats, TWO, seed);
      var onFirst =
          p.stream().limit(6).filter(id -> assignment.get(id) == assignment.get(p.get(0))).count();
      assertThat(onFirst).as("seed %s", seed).isEqualTo(4);
      assertThat(TeamBalancer.balanced(assignment, TWO)).as("seed %s", seed).isTrue();
    }
  }

  @Test
  void groupsAreKeptWholeWhenOnlyATighterPackingFitsThem() {
    var p = players(12);
    var seats =
        List.of(
            seat(p.get(0), p.get(1), p.get(2)),
            seat(p.get(1)),
            seat(p.get(2)),
            seat(p.get(3), p.get(4), p.get(5)),
            seat(p.get(4)),
            seat(p.get(5)),
            seat(p.get(6), p.get(7)),
            seat(p.get(7)),
            seat(p.get(8), p.get(9)),
            seat(p.get(9)),
            seat(p.get(10), p.get(11)),
            seat(p.get(11)));
    for (var seed = 0; seed < SEEDS; seed++) {
      var assignment = deal(seats, TWO, seed);
      sameTeam(assignment, p.get(0), p.get(1), p.get(2));
      sameTeam(assignment, p.get(3), p.get(4), p.get(5));
      sameTeam(assignment, p.get(6), p.get(7));
      sameTeam(assignment, p.get(8), p.get(9));
      sameTeam(assignment, p.get(10), p.get(11));
      assertThat(TeamBalancer.balanced(assignment, TWO)).as("seed %s", seed).isTrue();
    }
  }

  @Test
  void operatorPinsWinOverFriendship() {
    var p = players(6);
    var seats =
        List.of(
            pinned(TeamColor.RED, p.get(0), p.get(1)),
            pinned(TeamColor.BLUE, p.get(1)),
            seat(p.get(2)),
            seat(p.get(3)),
            seat(p.get(4)),
            seat(p.get(5)));
    for (var seed = 0; seed < SEEDS; seed++) {
      var assignment = deal(seats, TWO, seed);
      assertThat(assignment.get(p.get(0))).isEqualTo(TeamColor.RED);
      assertThat(assignment.get(p.get(1))).isEqualTo(TeamColor.BLUE);
      assertThat(TeamBalancer.balanced(assignment, TWO)).isTrue();
    }
  }

  @Test
  void anUnpinnedFriendFollowsAPinnedFriend() {
    var p = players(6);
    var seats =
        List.of(
            pinned(TeamColor.BLUE, p.get(0), p.get(1)),
            seat(p.get(1)),
            seat(p.get(2)),
            seat(p.get(3)),
            seat(p.get(4)),
            seat(p.get(5)));
    for (var seed = 0; seed < SEEDS; seed++) {
      var assignment = deal(seats, TWO, seed);
      assertThat(assignment.get(p.get(1))).isEqualTo(TeamColor.BLUE);
    }
  }

  @Test
  void friendsWhoBothPlayMedicAreStillSplit() {
    var p = players(6);
    var seats =
        List.of(
            kitted("medic", p.get(0), p.get(1)),
            kitted("medic", p.get(1)),
            seat(p.get(2), p.get(3)),
            seat(p.get(3)),
            seat(p.get(4)),
            seat(p.get(5)));
    for (var seed = 0; seed < SEEDS; seed++) {
      var assignment = deal(seats, TWO, seed);
      assertThat(assignment.get(p.get(0))).isNotEqualTo(assignment.get(p.get(1)));
      sameTeam(assignment, p.get(2), p.get(3));
      assertThat(TeamBalancer.balanced(assignment, TWO)).isTrue();
    }
  }

  @Test
  void aNonMedicFriendFollowsAMedicToTheirTeam() {
    var p = players(6);
    var seats =
        List.of(
            kitted("medic", p.get(0), p.get(2)),
            kitted("medic", p.get(1)),
            seat(p.get(2)),
            seat(p.get(3)),
            seat(p.get(4)),
            seat(p.get(5)));
    for (var seed = 0; seed < SEEDS; seed++) {
      var assignment = deal(seats, TWO, seed);
      assertThat(assignment.get(p.get(0))).isNotEqualTo(assignment.get(p.get(1)));
      sameTeam(assignment, p.get(0), p.get(2));
    }
  }

  @Test
  void teamsStayBalancedForEveryPlayerCountAndShape() {
    for (var count = 2; count <= 14; count++) {
      for (var teams : List.of(TWO, THREE)) {
        var p = players(count);
        var seats = new ArrayList<TeamBalancer.Seat>();
        for (var i = 0; i < count; i++) {
          // pairs, then a triple at the end where the count allows
          var friend =
              i % 3 == 0 && i + 1 < count ? new CombatantId[] {p.get(i + 1)} : new CombatantId[0];
          seats.add(seat(p.get(i), friend));
        }
        for (var seed = 0; seed < 25; seed++) {
          var assignment = deal(seats, teams, seed);
          assertThat(assignment).hasSize(count);
          assertThat(TeamBalancer.balanced(assignment, teams))
              .as("%s players on %s teams, seed %s", count, teams.size(), seed)
              .isTrue();
        }
      }
    }
  }

  @Test
  void aFixedSeedDealsTheSameTeamsEveryTime() {
    var p = players(9);
    var seats = new ArrayList<TeamBalancer.Seat>();
    for (var i = 0; i < p.size(); i++) {
      seats.add(
          seat(
              p.get(i),
              i % 2 == 0 && i + 1 < p.size()
                  ? new CombatantId[] {p.get(i + 1)}
                  : new CombatantId[0]));
    }
    var first = deal(seats, THREE, 42);
    assertThat(deal(seats, THREE, 42)).isEqualTo(first);
    assertThat(deal(List.copyOf(seats), THREE, 42).keySet())
        .containsExactlyElementsOf(first.keySet());
  }

  @Test
  void matchesWithoutFriendsInThemDealExactlyAsBefore() {
    var p = players(7);
    var plain = p.stream().map(id -> seat(id)).toList();
    var stranger = new CombatantId.Human(new UUID(2, 0));
    var strangers = p.stream().map(id -> seat(id, stranger)).toList();
    for (var seed = 0; seed < SEEDS; seed++) {
      assertThat(deal(strangers, THREE, seed)).isEqualTo(deal(plain, THREE, seed));
    }
  }

  @Test
  void wholeGroupsAreKeptWhenBothGreedyPackingsWouldSplit() {
    var p = players(18);
    var seats = new ArrayList<TeamBalancer.Seat>();
    var offset = 0;
    for (var size : List.of(5, 3, 3, 3, 2, 2)) {
      var members = p.subList(offset, offset + size);
      for (var member : members) {
        seats.add(seat(member, members.toArray(CombatantId[]::new)));
      }
      offset += size;
    }
    for (var seed = 0; seed < SEEDS; seed++) {
      var assignment = deal(seats, TWO, seed);
      var start = 0;
      for (var size : List.of(5, 3, 3, 3, 2, 2)) {
        assertThat(p.subList(start, start + size).stream().map(assignment::get).distinct())
            .hasSize(1);
        start += size;
      }
      assertThat(TeamBalancer.balanced(assignment, TWO)).isTrue();
    }
  }

  @Test
  void aMapNeedsTeams() {
    assertThatThrownBy(() -> deal(List.of(seat(players(1).getFirst())), List.of(), 1))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
