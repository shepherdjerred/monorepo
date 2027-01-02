package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.data.Offset.offset;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.StairQuarters;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import com.shepherdjerred.thestorm.sndbots.domain.map.TraversalCosts;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/** Each kind of step, and each odd place a body can find itself setting out from. */
final class StepsTest {
  private static final BlockPos START = new BlockPos(3, 3, 8);

  /** Open ground three deep. */
  private static TestBlocks field() {
    return TestBlocks.ground(20, 20, 3);
  }

  /** A walkway one wide and nothing beside it, so that there is one way to go. */
  private static TestBlocks walkway() {
    return TestBlocks.empty(20, 20, 20)
        .fill(new BlockPos(0, 2, 8), new BlockPos(19, 2, 8), BlockShape.FULL);
  }

  private static LivePath go(TestBlocks world, Vec3 from, BlockPos to) {
    return new LocalSearch(world).find(world, SearchRequest.of(from, Goal.at(to)));
  }

  private static LivePath go(TestBlocks world, BlockPos to) {
    var path = go(world, START.feet(), to);
    assertThat(path.complete()).as("%s", path).isTrue();
    return path;
  }

  private static List<Hop> hops(LivePath path) {
    return path.waypoints().stream().map(Waypoint::hop).toList();
  }

  @Test
  void levelGroundIsWalkedStraight() {
    var path = go(field(), START.offset(6, 0, 0));
    assertThat(hops(path)).hasSize(6).containsOnly(Hop.WALK);
    assertThat(path.ticks()).isCloseTo(6 * TraversalCosts.WALK, offset(0.01));
    assertThat(path.cost()).isCloseTo(path.ticks(), offset(0.01));
    assertThat(go(field(), START).steps()).as("already there").isEmpty();
  }

  @Test
  void aBlockIsJumpedAndASlabOrAStairIsWalkedUp() {
    var ledge = walkway().fill(START.offset(3, 0, 0), START.offset(9, 0, 0), BlockShape.FULL);
    assertThat(hops(go(ledge, START.offset(4, 1, 0)))).containsOnlyOnce(Hop.JUMP);
    var slab = walkway().fill(START.offset(3, 0, 0), START.offset(9, 0, 0), BlockShape.SLAB_BOTTOM);
    assertThat(hops(go(slab, START.offset(4, 1, 0)))).containsOnly(Hop.WALK);
    var stairs = walkway();
    for (var i = 0; i < 4; i++) stairs.stair(START.offset(3 + i, i, 0), StairQuarters.Facing.EAST);
    assertThat(hops(go(stairs, START.offset(6, 4, 0)))).hasSize(6).containsOnly(Hop.WALK);
  }

  @Test
  void aOneBlockLipIsJumpedOutOf() {
    var world = field().set(START.down(), BlockShape.PASSABLE);
    var path = go(world, START.down().feet(), START.offset(4, 0, 0));
    assertThat(path.complete()).isTrue();
    assertThat(hops(path)).startsWith(Hop.JUMP).hasSize(4);
  }

  @Test
  void aTwoHighWallIsNotJumped() {
    var world = walkway().fill(START.offset(3, 0, 0), START.offset(3, 1, 0), BlockShape.FULL);
    var path = go(world, START.feet(), START.offset(5, 0, 0));
    assertThat(path.outcome()).isNotEqualTo(LivePath.Outcome.COMPLETE);
    assertThat(path.effort().shutIn()).isTrue();
  }

  @Test
  void aFallIsTakenOnlyAsFarAsTheBodyPutsUpWith() {
    var world = TestBlocks.empty(20, 20, 20);
    world.fill(new BlockPos(0, 9, 8), new BlockPos(5, 9, 8), BlockShape.FULL);
    world.fill(new BlockPos(6, 2, 8), new BlockPos(12, 2, 8), BlockShape.FULL);
    var from = new BlockPos(3, 10, 8).feet();
    var to = new BlockPos(8, 3, 8);
    assertThat(go(world, from, to).complete()).as("seven down, never hurt").isFalse();
    var hardy = new Abilities(Pace.WALKING, new Abilities.Injury(6, 1), Optional.empty());
    var path = new LocalSearch(world).find(world, SearchRequest.of(from, Goal.at(to)).with(hardy));
    assertThat(path.complete()).isTrue();
    assertThat(hops(path)).contains(Hop.DROP);
    assertThat(path.cost() - path.ticks()).as("four health").isCloseTo(4, offset(0.01));
  }

  @Test
  void aShortGapIsLeaptWithItsLaunch() {
    var world = walkway().fill(new BlockPos(9, 2, 8), new BlockPos(11, 2, 8), BlockShape.PASSABLE);
    var path = go(world, new BlockPos(14, 3, 8));
    assertThat(hops(path)).containsOnlyOnce(Hop.LEAP);
    var leap = path.waypoints().stream().filter(point -> point.hop() == Hop.LEAP).findFirst();
    assertThat(leap.orElseThrow().launch()).isPresent();
    var grounded =
        new Abilities(new Pace(false, false, 0), Abilities.Injury.NONE, Optional.empty());
    assertThat(
            new LocalSearch(world)
                .find(
                    world,
                    SearchRequest.of(START.feet(), Goal.at(new BlockPos(14, 3, 8))).with(grounded))
                .complete())
        .isFalse();
  }

  @Test
  void aLadderIsClimbed() {
    var world = walkway().fill(START.offset(5, 0, 0), START.offset(5, 5, 0), BlockShape.FULL);
    world.fill(START.offset(4, 0, 0), START.offset(4, 5, 0), BlockShape.LADDER);
    var path = go(world, START.offset(5, 6, 0));
    assertThat(hops(path)).contains(Hop.CLIMB);
    assertThat(path.waypoints()).anyMatch(point -> point.landing() == Waypoint.Landing.CLIMB);
  }

  @Test
  void aRiverIsSwum() {
    var world = TestBlocks.ground(20, 20, 8);
    world.fill(new BlockPos(6, 3, 0), new BlockPos(13, 7, 19), BlockShape.LIQUID);
    var path = go(world, new Vec3(3.5, 8, 8.5), new BlockPos(16, 8, 8));
    assertThat(path.complete()).isTrue();
    assertThat(hops(path)).contains(Hop.SWIM);
    var under = go(world, new Vec3(9.5, 5.3, 8.5), new BlockPos(16, 8, 8));
    assertThat(under.complete()).as("from the middle of the water").isTrue();
    assertThat(hops(under)).startsWith(Hop.SWIM);
  }

  @Test
  void aDoorwayIsWalkedThroughAndACobwebInItIsWalkedRound() {
    var world = field().fill(new BlockPos(7, 3, 0), new BlockPos(7, 8, 19), BlockShape.FULL);
    world.fill(new BlockPos(7, 3, 10), new BlockPos(7, 4, 10), BlockShape.DOOR);
    world.fill(new BlockPos(7, 3, 8), new BlockPos(7, 4, 8), BlockShape.PASSABLE);
    assertThat(go(world, START.offset(8, 0, 0)).steps())
        .extracting(Step::cell)
        .contains(new BlockPos(7, 3, 8));
    world.cobweb(new BlockPos(7, 3, 8)).cobweb(new BlockPos(7, 4, 8));
    assertThat(go(world, START.offset(8, 0, 0)).steps())
        .extracting(Step::cell)
        .contains(new BlockPos(7, 3, 10));
  }

  @Test
  void lavaIsWalkedRound() {
    var world = field().fill(new BlockPos(6, 3, 4), new BlockPos(8, 3, 12), BlockShape.HAZARD);
    var path = go(world, START.offset(8, 0, 0));
    assertThat(path.steps()).noneMatch(step -> world.shape(step.cell()) == BlockShape.HAZARD);
  }

  @Test
  void aBodyOverAnEdgeSetsOutFromTheBlockItStandsOn() {
    // Its middle is past the walkway's end, over nothing, and only its heel is held up.
    var world =
        TestBlocks.empty(20, 20, 20)
            .fill(new BlockPos(0, 9, 8), new BlockPos(6, 9, 8), BlockShape.FULL);
    var path = go(world, new Vec3(7.2, 10, 8.5), new BlockPos(2, 10, 8));
    assertThat(path.complete()).isTrue();
    assertThat(path.steps().getFirst().cell()).isEqualTo(new BlockPos(6, 10, 8));
  }

  @Test
  void aBodyInTheAirSetsOutFromWhereItLands() {
    var path = go(field(), new Vec3(3.5, 9.4, 8.5), START.offset(5, 0, 0));
    assertThat(path.complete()).isTrue();
    assertThat(path.steps().getFirst().cell()).isEqualTo(START);
    assertThat(path.steps().getFirst().waypoint().hop()).isEqualTo(Hop.DROP);
  }

  @Test
  void aBodyOnAFenceOrHalfInABlockStillGetsAway() {
    var fence = field().set(START, BlockShape.FENCE);
    assertThat(go(fence, new Vec3(3.5, 4.5, 8.5), START.offset(5, 0, 0)).complete()).isTrue();
    var inside = field().set(START, BlockShape.FULL).set(START.up(), BlockShape.FULL);
    assertThat(go(inside, START.feet(), START.offset(5, 0, 0)).complete()).isTrue();
  }

  @Test
  void aBodyOnASlabStandsInTheCellAbove() {
    var world = field().set(START, BlockShape.SLAB_BOTTOM);
    var path = go(world, START.feet().plus(0, 0.5, 0), START.offset(4, 0, 0));
    assertThat(path.complete()).isTrue();
    assertThat(path.steps()).hasSize(4);
  }

  @Test
  void aGoalOfSeveralCellsIsMetAtTheNearest() {
    var cells = List.of(START.offset(9, 0, 4), START.offset(0, 0, 6), START.offset(9, 0, -4));
    var world = field();
    var path =
        new LocalSearch(world).find(world, SearchRequest.of(START.feet(), Goal.anyOf(cells)));
    assertThat(path.steps().getLast().cell()).isEqualTo(START.offset(0, 0, 6));
  }
}
