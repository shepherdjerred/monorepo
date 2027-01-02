package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.war.domain.Task.Job;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** Who is in which squad. */
final class RostersTest extends Maneuvers {

  @Test
  void squadsOfFiveKeepTheirMembersAndEachHasAnArcher() {
    raise(10);
    var first = squads(plan());
    assertThat(first.values()).hasSize(2).allMatch(squad -> squad.size() == 5);
    assertThat(first.values()).allMatch(squad -> squad.contains(bot(3)) || squad.contains(bot(7)));
    bots.remove(bot(1));
    plan(3);
    bots.put(bot(1), CAMP);
    assertThat(squads(plan(3))).isEqualTo(first);
  }

  @Test
  void aShareOfTheSideKeepsItsPlayersCompany() {
    players.add(new Tile(-1, 0));
    raise(10);
    var tasks = plan();
    assertThat(doing(tasks, Job.STAY).getFirst().bots()).hasSize(4);
    assertThat(squads(tasks).values().stream().mapToInt(Set::size).sum()).isEqualTo(10);
    players.clear();
    assertThat(doing(plan(), Job.STAY)).isEmpty();
  }

  @Test
  void aSquadScatteredForGoodJoinsAnother() {
    raise(10);
    var squad = squads(plan()).values().iterator().next();
    var n = 0;
    for (var bot : squad) bots.put(bot, new Tile(-3, n++));
    plan(90);
    assertThat(squads(plan())).hasSize(1);
    assertThat(goesIn(60, squad)).isTrue();
  }

  @Test
  void aMergedSquadSplitsOnceItIsTogetherAgain() {
    merge();
    plan(30);
    assertThat(squads(plan())).hasSize(1);
    var at = commander.rally(bot(0)).orElseThrow();
    bots.replaceAll((bot, was) -> at);
    for (var n = 0; n < 200 && squads(plan()).size() < 2; n++) march(plan());
    var split = squads(plan());
    assertThat(split.values()).hasSize(2).allMatch(squad -> squad.size() == 5);
    assertThat(split.values()).allMatch(squad -> squad.contains(bot(3)) || squad.contains(bot(7)));
    assertThat(plan()).extracting(task -> task.order().job()).contains(Job.TAKE);
  }

  @Test
  void theLastOfAnArmySplitAndJoinSoThatNoSquadIsTooSmall() {
    raise(10);
    plan();
    spend(10, bot(0), bot(2));
    assertThat(squads(plan(3)).values()).hasSize(2).allMatch(squad -> squad.size() == 4);
    spend(8, bot(1));
    assertThat(squads(plan(3)).values()).hasSize(1).allMatch(squad -> squad.size() == 7);
  }

  @Test
  void escortsDoNotCountTowardsASquadTheyAreNotIn() {
    players.add(new Tile(-3, 0));
    raise(10);
    var tasks = plan();
    var squad = squads(tasks);
    doing(tasks, Job.STAY).forEach(task -> squad.remove(task.order().squad()));
    var members = List.copyOf(squad.values().iterator().next());
    assertThat(members).hasSize(6);
    // Two of it and all four escorts are left: two is all there will ever be of it.
    spend(10, members.subList(0, 4).toArray(UUID[]::new));
    var went = false;
    for (var n = 0; n < 200 && !went; n++) {
      var next = plan();
      went = !doing(next, Job.TAKE).isEmpty();
      march(next);
    }
    assertThat(went).isTrue();
  }

  @Test
  void aSquadOfFourNeedsThreeToGoInWhileItsSideHasFive() {
    raise(10);
    bots.replaceAll((bot, at) -> new Tile(-3, 2));
    plan();
    spend(10, bot(0), bot(2));
    var fours = squads(plan(3));
    assertThat(fours.values()).hasSize(2).allMatch(squad -> squad.size() == 4);
    var late = new HashSet<UUID>();
    fours.values().forEach(squad -> squad.stream().limit(2).forEach(late::add));
    for (var n = 0; n < 60; n++) {
      var tasks = plan();
      assertThat(going(tasks)).isZero();
      walk(tasks, late);
    }
    late.remove(fours.values().iterator().next().iterator().next());
    assertThat(goesIn(20, late)).isTrue();
  }

  /** Neither side may wait for the other when both have next to nobody left. */
  @ParameterizedTest
  @CsvSource({"1, 1", "1, 4", "2, 1", "2, 4", "3, 1", "3, 4", "4, 1", "4, 4"})
  void theLastFewOfASideStillAttack(int left, int against) {
    enemies.replaceAll((tile, count) -> against);
    raise(10);
    plan();
    spend(10, IntStream.range(left, 10).mapToObj(Maneuvers::bot).toArray(UUID[]::new));
    var most = 0L;
    for (var n = 0; n < 200 && most == 0; n++) {
      var tasks = plan();
      most = going(tasks);
      march(tasks);
    }
    assertThat(most).isEqualTo(left);
  }

  /** Ten automatons in one squad, because half of them could not come together for a while. */
  private Set<UUID> merge() {
    raise(10);
    var stuck = squads(plan()).values().iterator().next();
    var n = 0;
    for (var bot : stuck) bots.put(bot, new Tile(-3, n++));
    plan(50);
    assertThat(squads(plan())).hasSize(1);
    return stuck;
  }
}
