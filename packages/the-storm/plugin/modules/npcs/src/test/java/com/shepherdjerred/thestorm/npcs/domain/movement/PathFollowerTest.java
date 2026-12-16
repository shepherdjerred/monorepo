package com.shepherdjerred.thestorm.npcs.domain.movement;

import static com.shepherdjerred.thestorm.npcs.domain.Fixtures.MOVEMENT;
import static com.shepherdjerred.thestorm.npcs.domain.Fixtures.spot;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import com.shepherdjerred.thestorm.npcs.domain.brain.Intent;
import com.shepherdjerred.thestorm.npcs.domain.geo.Rotation;
import com.shepherdjerred.thestorm.npcs.domain.geo.Spot;
import com.shepherdjerred.thestorm.npcs.domain.geo.Vec3;
import com.shepherdjerred.thestorm.npcs.domain.movement.Observation.Travel;
import com.shepherdjerred.thestorm.npcs.domain.movement.PathFollower.At;
import com.shepherdjerred.thestorm.npcs.domain.movement.Walker.Phase;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcPose;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;

final class PathFollowerTest {

  private static final Vec3 ORIGIN = new Vec3(0.5, 64, 0.5);
  private static final Spot SHOP = spot(0.5, 64, 4.5, 90);
  private static final Spot BED = spot(-4.5, 64, 0.5, 180);

  private final PathFollower follower = new PathFollower(MOVEMENT, new SplittableRandom(7));

  private static Observation seen(long tick, Vec3 position, Travel travel) {
    return new Observation(tick, position, Rotation.SOUTH, travel, Optional.empty());
  }

  private PathFollower.Tick start(Intent intent) {
    return follower.start(intent, new At(ORIGIN, Rotation.SOUTH), 0);
  }

  @Test
  void startingAtTheDestinationSettlesAtOnce() {
    var tick =
        follower.start(
            new Intent.Stand(SHOP, NpcPose.SNEAKING), new At(SHOP.position(), Rotation.SOUTH), 0);
    assertThat(tick.walker().phase()).isEqualTo(new Phase.Resting(Long.MAX_VALUE));
    assertThat(tick.moves()).containsExactly(new Move.Settle(SHOP.rotation(), NpcPose.SNEAKING));
  }

  @Test
  void startingElsewhereStandsUpAndAsksForAPathOnce() {
    var start = start(new Intent.Stand(SHOP, NpcPose.STANDING));
    assertThat(start.walker().pathTarget()).contains(SHOP.position());
    assertThat(start.moves())
        .containsExactly(
            new Move.Settle(Rotation.SOUTH, NpcPose.STANDING),
            new Move.Navigate(SHOP.position(), true));
    var planning = follower.tick(start.walker(), seen(1, ORIGIN, Travel.PLANNING));
    assertThat(planning.walker()).isSameAs(start.walker());
    assertThat(planning.moves()).isEmpty();
    var walking = follower.tick(planning.walker(), seen(2, ORIGIN, Travel.WALKING));
    assertThat(walking.walker().phase()).isInstanceOf(Phase.Following.class);
    assertThat(walking.moves()).isEmpty();
    var closer = ORIGIN.towards(SHOP.position(), 2);
    var inTransit = follower.tick(walking.walker(), seen(12, closer, Travel.WALKING));
    assertThat(inTransit.walker()).isSameAs(walking.walker());
    assertThat(inTransit.moves()).isEmpty();
    var arrived = follower.tick(walking.walker(), seen(24, SHOP.position(), Travel.ARRIVED));
    assertThat(arrived.walker().phase()).isEqualTo(new Phase.Resting(Long.MAX_VALUE));
    assertThat(arrived.moves())
        .containsExactly(
            new Move.ReleaseNavigator(), new Move.Settle(SHOP.rotation(), NpcPose.STANDING));
  }

  @Test
  void aPathPlanningTimeoutWaitsThenRetriesTheSameDestination() {
    var start = start(new Intent.Stand(SHOP, NpcPose.STANDING));
    var deadline = MOVEMENT.pathAttempts();
    var waiting = follower.tick(start.walker(), seen(deadline - 1L, ORIGIN, Travel.PLANNING));
    assertThat(waiting.moves()).isEmpty();
    var blocked = follower.tick(waiting.walker(), seen(deadline, ORIGIN, Travel.PLANNING));
    var retryAt = deadline + (long) MOVEMENT.dwellMinTicks();
    assertThat(blocked.walker().phase()).isEqualTo(new Phase.Retrying(SHOP.position(), retryAt));
    assertThat(blocked.moves()).containsExactly(new Move.ReleaseNavigator());
    var coolingDown = follower.tick(blocked.walker(), seen(retryAt - 1, ORIGIN, Travel.STOPPED));
    assertThat(coolingDown.moves()).isEmpty();
    var reissued = follower.tick(coolingDown.walker(), seen(retryAt, ORIGIN, Travel.STOPPED));
    assertThat(reissued.moves()).containsExactly(new Move.Navigate(SHOP.position(), true));
  }

  @Test
  void physicalProgressStartsADirectWalkWithoutPathNodes() {
    var start = start(new Intent.Stand(SHOP, NpcPose.STANDING));
    var closer = ORIGIN.towards(SHOP.position(), 0.1);
    var walking = follower.tick(start.walker(), seen(1, closer, Travel.PLANNING));
    assertThat(walking.walker().phase()).isInstanceOf(Phase.Following.class);
    assertThat(walking.moves()).isEmpty();
  }

  @Test
  void cancellationWithoutProgressWaitsAndDoesNotApplyTheDestinationPose() {
    var start = start(new Intent.Sleep(BED));
    var following = follower.tick(start.walker(), seen(1, ORIGIN, Travel.WALKING));
    var stuck = follower.tick(following.walker(), seen(2, ORIGIN, Travel.STOPPED));
    assertThat(stuck.moves()).containsExactly(new Move.ReleaseNavigator());
    assertThat(stuck.walker().phase())
        .isEqualTo(new Phase.Retrying(BED.position(), 2L + MOVEMENT.dwellMinTicks()));
    var retry =
        follower.tick(stuck.walker(), seen(2L + MOVEMENT.dwellMinTicks(), ORIGIN, Travel.STOPPED));
    assertThat(retry.moves()).containsExactly(new Move.Navigate(BED.position(), true));
    var arrived = follower.tick(retry.walker(), seen(200, BED.position(), Travel.ARRIVED));
    assertThat(arrived.moves())
        .containsExactly(
            new Move.ReleaseNavigator(), new Move.Settle(BED.rotation(), NpcPose.SLEEPING));
  }

  @Test
  void aShortPathThatMadeProgressReplansFromTheObservedPosition() {
    var start = start(new Intent.Stand(SHOP, NpcPose.STANDING));
    var following = follower.tick(start.walker(), seen(1, ORIGIN, Travel.WALKING));
    var endOfPartial = ORIGIN.towards(SHOP.position(), 2);
    var replan = follower.tick(following.walker(), seen(12, endOfPartial, Travel.STOPPED));
    assertThat(replan.moves()).containsExactly(new Move.Navigate(SHOP.position(), true));
    assertThat(replan.walker().phase())
        .isEqualTo(new Phase.Planning(SHOP.position(), 12L + MOVEMENT.pathAttempts(), 2, 1));
  }

  @Test
  void boundedPartialAttemptsEventuallyPauseBeforeRetrying() {
    var far = spot(0.5, 64, 40.5);
    var walker = start(new Intent.Stand(far, NpcPose.STANDING)).walker();
    var position = ORIGIN;
    var tick = 0L;
    for (var leg = 0; leg < MOVEMENT.maxReplans(); leg++) {
      var following = follower.tick(walker, seen(++tick, position, Travel.WALKING));
      position = position.towards(far.position(), 2);
      var partial = follower.tick(following.walker(), seen(++tick, position, Travel.STOPPED));
      assertThat(partial.moves()).containsExactly(new Move.Navigate(far.position(), true));
      walker = partial.walker();
    }
    var following = follower.tick(walker, seen(++tick, position, Travel.WALKING));
    var blocked =
        follower.tick(
            following.walker(), seen(++tick, position.towards(far.position(), 2), Travel.STOPPED));
    assertThat(blocked.moves()).containsExactly(new Move.ReleaseNavigator());
    assertThat(blocked.walker().phase())
        .isEqualTo(new Phase.Retrying(far.position(), tick + MOVEMENT.dwellMinTicks()));
  }

  @Test
  void wanderTargetsStayInsideTheRadiusAndDwellBetweenLegs() {
    var center = spot(100.5, 64, 100.5);
    var walker = start(new Intent.Wander(center, 6)).walker();
    var targets = new ArrayList<Vec3>();
    var now = 0L;
    for (var leg = 0; leg < 5; leg++) {
      var target = walker.pathTarget().orElseThrow();
      targets.add(target);
      assertThat(target.horizontalDistance(center.position())).isLessThanOrEqualTo(6);
      assertThat(target.y()).isEqualTo(center.position().y());
      var arrived = follower.tick(walker, seen(++now, target, Travel.ARRIVED));
      var rest = (Phase.Resting) arrived.walker().phase();
      assertThat(rest.until() - now)
          .isBetween((long) MOVEMENT.dwellMinTicks(), (long) MOVEMENT.dwellMaxTicks());
      now = rest.until();
      var nextLeg = follower.tick(arrived.walker(), seen(now, target, Travel.STOPPED));
      walker = nextLeg.walker();
      assertThat(walker.moving()).isTrue();
    }
    assertThat(targets).doesNotHaveDuplicates();
  }

  @Test
  void anUnreachableWanderPointIsReplacedAfterAPause() {
    var start = start(new Intent.Wander(spot(100.5, 64, 100.5), 6));
    var blocked = follower.tick(start.walker(), seen(1, ORIGIN, Travel.STOPPED));
    assertThat(blocked.moves()).containsExactly(new Move.ReleaseNavigator());
    var rest = (Phase.Resting) blocked.walker().phase();
    var next = follower.tick(blocked.walker(), seen(rest.until(), ORIGIN, Travel.STOPPED));
    assertThat(next.walker().pathTarget()).isPresent().isNotEqualTo(start.walker().pathTarget());
  }

  @Test
  void anUnreachableCombatDestinationDoesNotRequestAnAuthoredWalk() {
    var target = spot(8.5, 64, 0.5);
    for (var intent : List.of(new Intent.Pursue(target), new Intent.Flee(target))) {
      var start = start(intent);
      assertThat(start.moves()).last().isEqualTo(new Move.Navigate(target.position(), false));
      var blocked = follower.tick(start.walker(), seen(1, ORIGIN, Travel.STOPPED));
      assertThat(blocked.moves()).containsExactly(new Move.ReleaseNavigator());
      assertThat(blocked.walker().phase())
          .isEqualTo(new Phase.Retrying(target.position(), 1L + MOVEMENT.dwellMinTicks()));
    }
  }

  @Test
  void patrolsVisitStopsInOrderAndLoop() {
    var a = spot(0.5, 64, 2.5);
    var b = spot(2.5, 64, 2.5);
    var c = spot(2.5, 64, 0.5);
    var walker = start(new Intent.Patrol(List.of(a, b, c))).walker();
    var now = 0L;
    var visited = new ArrayList<Integer>();
    for (var leg = 0; leg < 4; leg++) {
      var target = walker.pathTarget().orElseThrow();
      var arrived = follower.tick(walker, seen(++now, target, Travel.ARRIVED));
      visited.add(arrived.walker().stop());
      now = ((Phase.Resting) arrived.walker().phase()).until();
      walker = follower.tick(arrived.walker(), seen(now, target, Travel.STOPPED)).walker();
    }
    assertThat(visited).containsExactly(0, 1, 2, 0);
  }

  @Test
  void aPausedOrBlockedPatrolKeepsItsCurrentStop() {
    var intent = new Intent.Patrol(List.of(SHOP, BED));
    var start = start(intent);
    var first = follower.tick(start.walker(), seen(8, SHOP.position(), Travel.ARRIVED));
    var departedAt = ((Phase.Resting) first.walker().phase()).until();
    var second = follower.tick(first.walker(), seen(departedAt, SHOP.position(), Travel.STOPPED));
    var paused = PathFollower.pause(second.walker(), departedAt + 1);
    assertThat(paused.moves()).containsExactly(new Move.ReleaseNavigator());
    assertThat(paused.walker().stop()).isEqualTo(1);
    var resumed =
        follower.tick(paused.walker(), seen(departedAt + 50, SHOP.position(), Travel.STOPPED));
    assertThat(resumed.moves()).containsExactly(new Move.Navigate(BED.position(), true));
    var blocked =
        follower.tick(resumed.walker(), seen(departedAt + 51, SHOP.position(), Travel.STOPPED));
    assertThat(blocked.walker().stop()).isEqualTo(1);
    assertThat(blocked.walker().phase()).isInstanceOf(Phase.Retrying.class);
  }

  @Test
  void watchUsesShorterStopsAndAdvancesPastABlockedStop() {
    var watch = follower.forWatch();
    var a = spot(0.5, 64, 2.5);
    var b = spot(2.5, 64, 2.5);
    var intent = new Intent.Patrol(List.of(a, b));
    var start = watch.start(intent, new At(a.position(), Rotation.SOUTH), 0);
    var arrived = (Phase.Resting) start.walker().phase();
    assertThat(arrived.until()).isBetween(5L, 10L);
    var walker =
        watch.tick(start.walker(), seen(arrived.until(), a.position(), Travel.STOPPED)).walker();
    assertThat(walker.stop()).isEqualTo(1);
    var now = arrived.until();
    for (var retry = 0; retry < MOVEMENT.maxReplans(); retry++) {
      var waiting = watch.tick(walker, seen(++now, a.position(), Travel.STOPPED));
      assertThat(waiting.moves()).containsExactly(new Move.ReleaseNavigator());
      var retrying = (Phase.Retrying) waiting.walker().phase();
      assertThat(waiting.walker().stop()).isEqualTo(1);
      now = retrying.at();
      walker = watch.tick(waiting.walker(), seen(now, a.position(), Travel.STOPPED)).walker();
    }
    var blocked = watch.tick(walker, seen(++now, a.position(), Travel.STOPPED));
    assertThat(blocked.moves()).containsExactly(new Move.ReleaseNavigator());
    var cooldown = (Phase.Blocked) blocked.walker().phase();
    assertThat(cooldown.until() - now).isBetween(5L, 10L);
    var next = watch.tick(blocked.walker(), seen(cooldown.until(), a.position(), Travel.STOPPED));
    assertThat(next.walker().stop()).isZero();
    assertThat(next.walker().phase()).isInstanceOf(Phase.Resting.class);
  }

  @Test
  void patrolStartsAtTheClosestStopAndResumesTheInterruptedLeg() {
    var a = spot(0.5, 64, 2.5);
    var b = spot(12.5, 64, 2.5);
    var intent = new Intent.Patrol(List.of(a, b));
    var origin = new At(new Vec3(10.5, 64, 0.5), Rotation.SOUTH);
    var start = follower.start(intent, origin, 0);
    assertThat(start.walker().pathTarget()).contains(b.position());
    var current = new At(new Vec3(3.5, 64, 2.5), Rotation.SOUTH);
    var resumed = follower.resume(start.walker(), intent, current, 50);
    assertThat(resumed.walker().pathTarget()).contains(b.position());
    assertThat(resumed.walker().stop()).isEqualTo(1);
  }

  @Test
  void aRestingNpcLooksAtANearbyPlayerThenBack() {
    var start =
        follower.start(
            new Intent.Stand(SHOP, NpcPose.STANDING), new At(SHOP.position(), SHOP.rotation()), 0);
    var eyes = SHOP.position().plus(new Vec3(3, 1.62, 0));
    var looking =
        follower.tick(
            start.walker(),
            new Observation(
                1, SHOP.position(), SHOP.rotation(), Travel.STOPPED, Optional.of(eyes)));
    var face = (Move.Face) looking.moves().getFirst();
    assertThat(face.facing().yaw()).isCloseTo(-90f, within(1.0e-3f));
    assertThat(face.facing().pitch()).isCloseTo(0f, within(1.0e-3f));
    var still =
        follower.tick(
            start.walker(),
            new Observation(2, SHOP.position(), face.facing(), Travel.STOPPED, Optional.of(eyes)));
    assertThat(still.moves()).isEmpty();
    var back =
        follower.tick(
            start.walker(),
            new Observation(
                3, SHOP.position(), new Rotation(10, 0), Travel.STOPPED, Optional.empty()));
    assertThat(back.moves()).containsExactly(new Move.Face(SHOP.rotation()));
  }

  @Test
  void facingAListenerTurnsOnlyWhenNeeded() {
    var at = new At(SHOP.position(), Rotation.SOUTH);
    var east = SHOP.position().plus(new Vec3(3, 1.62, 0));
    var turn = PathFollower.face(at, east);
    assertThat(turn).singleElement().isInstanceOf(Move.Face.class);
    var facing = ((Move.Face) turn.getFirst()).facing();
    assertThat(facing.yaw()).isCloseTo(-90f, within(1.0e-3f));
    assertThat(PathFollower.face(new At(SHOP.position(), facing), east)).isEmpty();
  }

  @Test
  void aSleepingNpcDoesNotLookAround() {
    var start = follower.start(new Intent.Sleep(BED), new At(BED.position(), Rotation.SOUTH), 0);
    assertThat(start.moves()).containsExactly(new Move.Settle(BED.rotation(), NpcPose.SLEEPING));
    var tick =
        follower.tick(
            start.walker(),
            new Observation(
                1,
                BED.position(),
                Rotation.SOUTH,
                Travel.STOPPED,
                Optional.of(new Vec3(3, 65, 3))));
    assertThat(tick.moves()).isEmpty();
  }

  @Test
  void retargetingToTheSameIntentChangesNothing() {
    var intent = new Intent.Stand(SHOP, NpcPose.STANDING);
    var start = start(intent);
    var same = follower.retarget(start.walker(), intent, new At(ORIGIN, Rotation.SOUTH), 5);
    assertThat(same.walker()).isSameAs(start.walker());
    assertThat(same.moves()).isEmpty();
  }

  @Test
  void retargetingMidPlanReleasesTheNavigator() {
    var start = start(new Intent.Stand(SHOP, NpcPose.STANDING));
    var changed =
        follower.retarget(start.walker(), new Intent.Sleep(BED), new At(ORIGIN, Rotation.SOUTH), 5);
    assertThat(changed.moves())
        .containsExactly(
            new Move.ReleaseNavigator(),
            new Move.Settle(Rotation.SOUTH, NpcPose.STANDING),
            new Move.Navigate(BED.position(), true));
    assertThat(changed.walker().pathTarget()).contains(BED.position());
  }

  @Test
  void settingsRejectSlidingSpeedsAndAnInvertedDwellRange() {
    assertThatThrownBy(() -> new MovementSettings(0.3, 0.3, 1, 1, 0, 0, 0, 5, 10))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new MovementSettings(0.2, 0.1, 1, 1, 0, 0, 0, 5, 10))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new MovementSettings(0.2, 0.3, 1, 1, 0, 5, 4, 5, 10))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
