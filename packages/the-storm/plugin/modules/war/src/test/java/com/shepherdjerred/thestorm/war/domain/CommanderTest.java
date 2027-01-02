package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.war.domain.Task.Job;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** What squads are told to do. */
final class CommanderTest extends Maneuvers {

  private static final Tile CLIFF = new Tile(-2, 1);

  @Test
  void aSquadGathersBesideItsTargetAndGoesInOnceFourOfFiveAreThere() {
    raise(5);
    var gathering = plan().getFirst();
    assertThat(gathering.job()).isEqualTo(Job.REGROUP);
    assertThat(gathering.order().job()).isEqualTo(Job.TAKE);
    assertThat(gathering.tile().neighbours()).contains(gathering.order().tile());
    bots.replaceAll((bot, at) -> new Tile(-3, 2));
    for (var n = 0; n < 3; n++) bots.replace(bot(n), gathering.tile());
    assertThat(doing(plan(), Job.TAKE)).isEmpty();
    bots.replace(bot(3), gathering.tile());
    var push = plan();
    assertThat(doing(push, Job.TAKE).getFirst().bots())
        .containsExactlyInAnyOrder(bot(0), bot(1), bot(2), bot(3));
    assertThat(doing(push, Job.REGROUP).getFirst().bots()).containsExactly(bot(4));
  }

  @Test
  void aSquadWaitsOnlySoLongForItsLastFew() {
    raise(5);
    var at = plan().getFirst().tile();
    bots.replaceAll((bot, was) -> new Tile(-3, 2));
    for (var n = 0; n < 3; n++) bots.replace(bot(n), at);
    assertThat(doing(plan(5), Job.TAKE)).isEmpty();
    assertThat(doing(plan(1.5), Job.TAKE)).hasSize(1);
  }

  @Test
  void aSquadUnderHalfStrengthNeverGoesIn() {
    raise(5);
    for (var n = 2; n < 5; n++) bots.remove(bot(n));
    for (var n = 0; n < 80; n++) {
      var tasks = plan();
      assertThat(doing(tasks, Job.TAKE)).isEmpty();
      march(tasks);
    }
  }

  @Test
  void aPushHaltsAtThreeAndPullsBackAtTwo() {
    push();
    bots.remove(bot(0));
    assertThat(doing(plan(), Job.TAKE)).hasSize(1);
    bots.remove(bot(1));
    var halted = plan();
    assertThat(doing(halted, Job.TAKE)).isEmpty();
    assertThat(doing(halted, Job.HOLD).getFirst().bots())
        .containsExactlyInAnyOrder(bot(2), bot(3), bot(4));
    bots.remove(bot(2));
    assertThat(plan()).allMatch(task -> task.order().job() == Job.REGROUP);
  }

  @Test
  void whoComesBackDuringAPushWaitsWhereTheSquadGathered() {
    push();
    bots.remove(bot(0));
    plan();
    bots.put(bot(0), new Tile(-3, 2));
    var tasks = plan();
    var rally = commander.rally(bot(0)).orElseThrow();
    assertThat(doing(tasks, Job.REGROUP))
        .containsExactly(new Task(tasks.getFirst().order(), Job.REGROUP, rally, List.of(bot(0))));
  }

  @Test
  void twoSquadsGoForTheWeakestChunkFromDifferentSides() {
    enemies.replaceAll((tile, count) -> 4);
    enemies.put(new Tile(0, 3), 1);
    enemies.remove(new Tile(0, 2));
    enemies.put(new Tile(1, 2), 4);
    hold(new Tile(0, 2));
    raise(10);
    plan();
    var tasks = plan();
    assertThat(tasks).extracting(task -> task.order().tile()).containsOnly(new Tile(0, 3));
    assertThat(tasks).extracting(Task::tile).doesNotHaveDuplicates();
  }

  @Test
  void aBigArmyKeepsASquadBack() {
    for (var z = 0; z < 6; z++) hold(new Tile(0, z));
    for (var z = 0; z < 6; z++) hold(new Tile(1, z));
    enemies.clear();
    for (var z = 0; z < 6; z++) enemies.put(new Tile(2, z), 2);
    raise(20);
    bots.replaceAll((bot, at) -> new Tile(0, 2));
    plan();
    var orders = new HashSet<>(plan().stream().map(Task::order).toList());
    assertThat(orders).hasSize(4);
    assertThat(orders.stream().filter(order -> order.job() == Job.HOLD))
        .singleElement()
        .satisfies(order -> assertThat(order.tile().x()).isZero());
  }

  @Test
  void ordersStayTheSameWhileNothingChanges() {
    raise(20);
    plan();
    var first = plan().stream().map(Task::order).collect(Collectors.toUnmodifiableSet());
    for (var n = 0; n < 20; n++) {
      assertThat(plan().stream().map(Task::order).collect(Collectors.toUnmodifiableSet()))
          .isEqualTo(first);
    }
  }

  @Test
  void squadsFacingNobodySplitWithoutGathering() {
    enemies.clear();
    enemies.put(new Tile(5, 5), 1);
    raise(5);
    plan();
    var tasks = plan();
    assertThat(tasks).allMatch(task -> task.job() == Job.TAKE).hasSize(2);
    assertThat(tasks).extracting(Task::tile).doesNotHaveDuplicates();
  }

  /** There is a way from everywhere to one of the chunks they start from, and to no other. */
  @Test
  void nobodyIsSentToAChunkThereIsNoWayTo() {
    enemies.clear();
    enemies.put(new Tile(5, 5), 1);
    var only = new Tile(0, 2);
    raise(
        5,
        (from, to) ->
            to.x() < 0 || to.equals(only) ? Plain.FLAT.walk(from, to) : Double.POSITIVE_INFINITY);
    plan();
    assertThat(plan())
        .singleElement()
        .satisfies(task -> {
          assertThat(task.job()).isEqualTo(Job.TAKE);
          assertThat(task.tile()).isEqualTo(only);
        });
  }

  @Test
  void aSquadThatCannotReachItsRallyGathersWhereItCan() {
    raise(5);
    plan();
    bots.replaceAll((bot, at) -> new Tile(-3, 0));
    assertThat(goesIn(60, bots.keySet())).isTrue();
  }

  /** Flat ground with one chunk, such as a cliff, that nobody can stand in. */
  private static double cliff(Tile from, Tile to) {
    return from.equals(CLIFF) || to.equals(CLIFF)
        ? Double.POSITIVE_INFINITY
        : Plain.FLAT.walk(from, to);
  }

  @ParameterizedTest
  @ValueSource(ints = {5, 10})
  void nobodyIsToldToGatherWhereNobodyCanStand(int count) {
    raise(count, CommanderTest::cliff);
    bots.replaceAll((bot, at) -> CLIFF);
    for (var n = 0; n < 400; n++) {
      assertThat(plan()).isNotEmpty().extracting(Task::tile).doesNotContain(CLIFF);
    }
  }

  @Test
  void aPushHaltedWhereNobodyCanStandFallsBackToWhereItGathered() {
    raise(5, CommanderTest::cliff);
    var tasks = plan();
    while (doing(tasks, Job.TAKE).isEmpty()) {
      march(tasks);
      tasks = plan();
    }
    var rally = commander.rally(bot(0)).orElseThrow();
    bots.replaceAll((bot, at) -> CLIFF);
    bots.remove(bot(0));
    plan();
    bots.remove(bot(1));
    assertThat(doing(plan(), Job.HOLD)).extracting(Task::tile).containsExactly(rally);
  }

  @Test
  void aPushThatNeverGetsThereIsCalledOff() {
    var target = push().getFirst().order().tile();
    bots.replaceAll((bot, at) -> CAMP);
    var left = false;
    for (var n = 0; n < 240 && !left; n++) {
      left =
          plan().stream().noneMatch(task -> task.job() == Job.TAKE && task.tile().equals(target));
    }
    assertThat(left).isTrue();
  }

  @Test
  void aHaltedPushWhoseOthersNeverComeGathersAgain() {
    push();
    for (var n = 0; n < 2; n++) bots.replace(bot(n), new Tile(-3, 2));
    bots.remove(bot(0));
    bots.remove(bot(1));
    assertThat(doing(plan(), Job.HOLD)).hasSize(1);
    bots.put(bot(0), new Tile(-3, 0));
    bots.put(bot(1), new Tile(-3, 1));
    assertThat(doing(plan(40), Job.HOLD)).isEmpty();
  }

  @Test
  void aHoldLastsUntilItsChunkIsLostOrAnotherIsAttacked() {
    garrison();
    var held = defend(Map.of()).getFirst().order();
    assertThat(held.job()).isEqualTo(Job.HOLD);
    // Somebody walking about next door is not an attack.
    for (var n = 0; n < 40; n++) {
      assertThat(defend(Map.of(new Tile(n % 2, 5), 1)).getFirst().order()).isEqualTo(held);
    }
    var attacked = new Tile(0, held.tile().z() == 5 ? 4 : 5);
    assertThat(defend(Map.of(attacked, 4)).getFirst().order().tile()).isEqualTo(attacked);
    // Once it is there, trouble elsewhere does not call it away from trouble here.
    var both = Map.of(attacked, 4, held.tile(), 4);
    for (var n = 0; n < 40; n++) {
      assertThat(defend(both).getFirst().order().tile()).isEqualTo(attacked);
    }
  }

  @Test
  void aHoldIsNotGivenUpTheMomentItsAttackersStepOut() {
    garrison();
    var here = new Tile(0, 2);
    var there = new Tile(0, 4);
    assertThat(defend(Map.of(here, 3)).getFirst().order().tile()).isEqualTo(here);
    for (var n = 0; n < 20; n++) {
      assertThat(defend(Map.of(there, 3)).getFirst().order().tile()).isEqualTo(here);
    }
    for (var n = 0; n < 24; n++) defend(Map.of(there, 3));
    assertThat(defend(Map.of(there, 3)).getFirst().order().tile()).isEqualTo(there);
  }

  /** One squad of five in the middle of a push. */
  private List<Task> push() {
    raise(5);
    march(plan());
    var push = plan();
    march(push);
    assertThat(doing(push, Job.TAKE)).hasSize(1);
    return push;
  }

  private void hold(Tile tile) {
    war.conquest().advance(Map.of(tile, new Headcount(1, 0)), 5);
    assertThat(war.conquest().holds(Side.ATTACKERS, tile)).isTrue();
  }

  /** One squad of defenders instead of the attackers. */
  private void garrison() {
    commander = new Commander(Side.DEFENDERS, Plain.FLAT, RULES);
    for (var n = 0; n < 5; n++) {
      commander.enlist(bot(n), n == 3);
      bots.put(bot(n), new Tile(0, 2));
    }
  }

  private List<Task> defend(Map<Tile, Integer> attackers) {
    var standing = new HashMap<Tile, Headcount>();
    attackers.forEach((tile, count) -> standing.put(tile, new Headcount(count, 0)));
    return commander.plan(new Scene(war, standing, bots, players), STEP).tasks();
  }
}
