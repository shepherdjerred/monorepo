package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.Boxes;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/** An automaton digs and builds only when it cannot walk, and no longer than it has to. */
final class BreakoutTest {
  private static final int SIZE = 120;
  private static final int FLOOR = 3;
  private static final Vec3 START = new Vec3(20.5, FLOOR, 60.5);
  private static final Errand EAST = new Errand(new Vec3(40.5, FLOOR, 60.5));

  private final BlockGrid ground =
      BlockGrid.of(
          new GridBounds(new BlockPos(0, 0, 0), SIZE, 12, SIZE),
          (x, y, z) -> y < FLOOR ? Block.SOLID : Block.AIR);
  private Tools tools = new Tools(10, 16);
  private final Pilot pilot = new Pilot(1, new Charts());
  private boolean time = true;

  /** Whether searches stop short. */
  private boolean hurried;

  private long tick;

  private final class Charts implements Pilot.Chartroom {
    private final LocalSearch search = new LocalSearch(ground);

    @Override
    public boolean large(long now) {
      return true;
    }

    @Override
    public LivePath find(BlockView blocks, SearchRequest request) {
      return search.find(blocks, hurried ? request.withBudget(5) : request);
    }

    @Override
    public Optional<Reach> reach(Pilot.Scene scene, SearchRequest request) {
      return time ? Pilot.Chartroom.super.reach(scene, request) : Optional.empty();
    }

    @Override
    public Recheck recheck(BlockView blocks, ShortRange.Ahead ahead) {
      return search.recheck(blocks, ahead);
    }
  }

  /** What it sets about after one more thought. */
  private Optional<Toil> think(Vec3 feet) {
    var _ = lead(feet);
    return pilot.toil(1);
  }

  private List<Waypoint> lead(Vec3 feet) {
    return lead(feet, EAST);
  }

  private List<Waypoint> lead(Vec3 feet, Errand errand) {
    tick += 5;
    var self = Fixtures.combatant(1, Fixtures.RED, feet);
    var hands = new Pilot.Hands(false, () -> Optional.of(tools));
    return pilot
        .lead(errand, new Pilot.Scene(self, tick, ground.publish(), hands))
        .orElseGet(List::of);
  }

  private Optional<Labour> next(Vec3 feet) {
    return think(feet).flatMap(toil -> toil.next(ground.now()).labour());
  }

  private void wall(int from, int to) {
    Boxes.fill(ground, new BlockPos(30, FLOOR, from), new BlockPos(30, FLOOR + 3, to), Block.SOLID);
  }

  /** Solid all round the start, with room for one body. */
  private void cell() {
    Boxes.fill(ground, new BlockPos(18, FLOOR, 58), new BlockPos(22, FLOOR + 4, 62), Block.SOLID);
    Boxes.fill(ground, new BlockPos(20, FLOOR, 60), new BlockPos(20, FLOOR + 1, 60), Block.AIR);
  }

  @Test
  void nobodyDigsThroughAWallWithAWayRound() {
    wall(1, SIZE - 1);
    var feet = START;
    for (var n = 0; n < 200; n++) {
      assertThat(think(feet)).as("thought %d", n).isEmpty();
      feet = new Vec3(Math.min(29.5, feet.x() + 0.5), FLOOR, 60.5);
    }
  }

  @Test
  void aWallRightAcrossIsDugThroughABlockAtATime() {
    wall(0, SIZE - 1);
    var feet = new Vec3(29.5, FLOOR, 60.5);
    var first = next(feet).orElseThrow();
    assertThat(first.kind()).isEqualTo(Labour.Kind.BREAK);
    assertThat(first.cell().x()).isEqualTo(30);
    ground.set(first.cell(), Block.AIR);
    var second = pilot.toil(1).orElseThrow().next(ground.publish());
    assertThat(second.labour()).isPresent().isNotEqualTo(Optional.of(first));
    assertThat(second.cleared()).as("not before it has looked again").isFalse();
    assertThat(think(feet).orElseThrow().next(ground.now()).cleared()).isTrue();
  }

  @Test
  void nobodyGoesOnDiggingOnceThereIsAWay() {
    cell();
    assertThat(next(START)).isPresent();
    Boxes.fill(ground, new BlockPos(20, FLOOR, 61), new BlockPos(20, FLOOR + 1, 63), Block.AIR);
    assertThat(think(START)).isEmpty();
  }

  @Test
  void nobodyDigsBeforeItIsKnownThatThereIsNoWay() {
    cell();
    time = false;
    for (var n = 0; n < 10; n++) assertThat(think(START)).isEmpty();
    time = true;
    assertThat(next(START)).isPresent();
  }

  @Test
  void whoCannotBreakOutStaysWhereItIs() {
    cell();
    for (var x = 18; x <= 22; x++)
      for (var z = 58; z <= 62; z++)
        for (var y = 0; y <= FLOOR + 4; y++) tools.bedrock.add(new BlockPos(x, y, z));
    for (var n = 0; n < 40; n++) assertThat(think(START)).isEmpty();
  }

  /** A ring nobody can break round where it is sent, and nothing to build a way over it with. */
  @Test
  void whoCannotBreakInWaitsOutside() {
    tools = new Tools(10, 0);
    for (var x = 37; x <= 44; x++)
      for (var z = 57; z <= 64; z++)
        for (var y = 0; y < FLOOR + 4; y++) {
          var cell = new BlockPos(x, y, z);
          tools.bedrock.add(cell);
          if (x == 37 || x == 44 || z == 57 || z == 64) ground.set(cell, Block.SOLID);
        }
    var feet = START;
    for (var n = 0; n < 120; n++) {
      var way = lead(feet);
      assertThat(pilot.toil(1)).as("thought %d", n).isEmpty();
      if (!way.isEmpty()) feet = way.get(Math.min(2, way.size()) - 1).pos();
    }
    assertThat(feet.distance(new Vec3(40.5, FLOOR, 60.5))).isLessThan(6);
  }

  @Test
  void aBlockThatHasComeToBearAFriendIsLeft() {
    cell();
    var first = next(START).orElseThrow();
    tools.kept.add(first.cell());
    assertThat(next(START)).isPresent().isNotEqualTo(Optional.of(first));
  }

  @Test
  void whoGetsNowhereDiggingTriesElsewhere() {
    cell();
    var first = next(START).orElseThrow();
    var last = first;
    for (var n = 0; n < 40 && last.equals(first); n++) last = next(START).orElseThrow();
    assertThat(last).isNotEqualTo(first);
  }

  /** Finds out that it can walk somewhere that no search gets to. */
  private void walks() {
    hurried = true;
    for (var n = 0; n < 4; n++) lead(START, EAST);
    assertThat(pilot.toil(1)).isEmpty();
    hurried = false;
  }

  private void digsSoon(Errand errand) {
    for (var waited = 0; pilot.toil(1).isEmpty(); waited++) {
      assertThat(waited).isLessThan(10);
      lead(START, errand);
    }
  }

  /** That it can walk to one place says nothing of another. */
  @Test
  void whatItFoundOutForOnePostDoesNotHoldItUpAtTheNext() {
    walks();
    Boxes.fill(ground, new BlockPos(8, FLOOR, 58), new BlockPos(12, FLOOR + 3, 62), Block.SOLID);
    Boxes.fill(ground, new BlockPos(10, FLOOR, 60), new BlockPos(10, FLOOR + 1, 60), Block.AIR);
    digsSoon(new Errand(new Vec3(10.5, FLOOR, 60.5)));
  }

  @Test
  void whatItFoundOutBeforeItWasIdleDoesNotHoldItUpAfter() {
    walks();
    pilot.rest();
    cell();
    digsSoon(EAST);
  }
}
