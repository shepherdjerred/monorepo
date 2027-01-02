package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

/** When a bot plans its way, and when it leaves well alone. */
final class PilotTest {
  private static final int FLOOR = 3;
  private static final Vec3 START = new Vec3(5.5, FLOOR, 20.5);

  private final BlockGrid ground =
      BlockGrid.of(
          new GridBounds(new BlockPos(0, 0, 0), 60, 16, 40),
          (x, y, z) -> y < FLOOR ? Block.SOLID : Block.AIR);
  private final List<SearchRequest> asked = new ArrayList<>();
  private final Pilot pilot = new Pilot(1, new Charts());
  private long tick;

  private final class Charts implements Pilot.Chartroom {
    private final LocalSearch search = new LocalSearch(ground);

    @Override
    public boolean large(long now) {
      return true;
    }

    @Override
    public LivePath find(BlockView blocks, SearchRequest request) {
      asked.add(request);
      return search.find(blocks, request);
    }

    @Override
    public Recheck recheck(BlockView blocks, ShortRange.Ahead ahead) {
      return search.recheck(blocks, ahead);
    }
  }

  /** Straight along x, as the map has it. */
  private static Errand east(int from, int to) {
    return Errand.along(
        IntStream.rangeClosed(from, to)
            .mapToObj(x -> new Waypoint(new Vec3(x + 0.5, FLOOR, 20.5), Hop.WALK))
            .toList());
  }

  private static CombatantView body(Vec3 at, boolean stands) {
    return Fixtures.combatant(1, new TeamId("red"), at).withMotion(false, stands);
  }

  private List<Waypoint> lead(Errand errand, Vec3 at, int ticks) {
    return lead(errand, body(at, true), ticks);
  }

  private List<Waypoint> lead(Errand errand, CombatantView self, int ticks) {
    tick += ticks;
    return pilot.lead(errand, new Pilot.Scene(self, tick, ground.publish(), false)).orElseThrow();
  }

  private void dig(int x, int y, int z) {
    ground.set(new BlockPos(x, y, z), Block.AIR);
  }

  @Test
  void aGoodPathIsKeptAndItsStepsDroppedAsTheyAreMade() {
    var first = lead(east(6, 15), START, 5);
    assertThat(first.getLast().pos()).isEqualTo(new Vec3(15.5, FLOOR, 20.5));
    for (var x = 6; x <= 14; x++) {
      var left = lead(east(x, 15), new Vec3(x + 0.5, FLOOR, 20.5), 25);
      assertThat(left).isEqualTo(first.subList(first.size() - (15 - x), first.size()));
    }
    assertThat(lead(east(15, 15), new Vec3(15.4, FLOOR, 20.5), 25)).isEmpty();
    assertThat(asked).hasSize(1);
  }

  @Test
  void aHoleAcrossThePathIsGoneRoundAndOneElsewhereIgnored() {
    lead(east(6, 15), START, 5);
    dig(8, FLOOR - 1, 30);
    lead(east(6, 15), START, 5);
    assertThat(asked).hasSize(1);
    for (var y = 0; y < FLOOR; y++) dig(8, y, 20);
    var round = lead(east(6, 15), START, 5);
    assertThat(asked).hasSize(2);
    assertThat(round)
        .noneMatch(point -> BlockPos.of(point.pos()).equals(new BlockPos(8, FLOOR, 20)));
  }

  @Test
  void aBodyKnockedOffItsPathPlansAgain() {
    lead(east(6, 15), START, 5);
    lead(east(6, 15), new Vec3(6.5, FLOOR, 23.5), 5);
    assertThat(asked).hasSize(2);
    assertThat(asked.getLast().journey().from()).isEqualTo(new Vec3(6.5, FLOOR, 23.5));
  }

  @Test
  void aBodyThatLandsBelowItsPathPlansAgainFromThere() {
    lead(east(6, 15), START, 5);
    dig(5, FLOOR - 1, 20);
    var out = lead(east(6, 15), new Vec3(5.5, FLOOR - 1, 20.5), 5);
    assertThat(asked).hasSize(2);
    assertThat(out.getFirst().hop()).isEqualTo(Hop.JUMP);
  }

  @Test
  void aBodyWalkingOffALedgeIsNotSentBackToItsTakeOff() {
    for (var x = 9; x <= 12; x++)
      for (var z = 15; z <= 25; z++) for (var y = 1; y < FLOOR; y++) dig(x, y, z);
    var way = lead(Errand.to(new Vec3(10.5, 1, 20.5)), START, 5);
    assertThat(way).extracting(Waypoint::hop).contains(Hop.DROP);
    var over = lead(Errand.to(new Vec3(10.5, 1, 20.5)), new Vec3(9.2, FLOOR, 20.5), 5);
    assertThat(over.getFirst().hop()).isEqualTo(Hop.DROP);
  }

  @Test
  void aBodyIsNeverLedOverAFallThatHurtsIt() {
    for (var x = 8; x < 20; x++)
      for (var z = 0; z < 40; z++)
        for (var y = FLOOR; y < FLOOR + 5; y++) ground.set(new BlockPos(x, y, z), Block.SOLID);
    // Off the far side it is five down; the steps at the edge of the map hurt nobody.
    for (var y = 0; y < 5; y++)
      for (var x = 20; x < 25 - y; x++) ground.set(new BlockPos(x, FLOOR + y, 39), Block.SOLID);
    var way = lead(Errand.to(new Vec3(25.5, FLOOR, 24.5)), new Vec3(18.5, FLOOR + 5, 24.5), 5);
    var from = FLOOR + 5.0;
    for (var point : way) {
      assertThat(from - point.pos().y()).isLessThanOrEqualTo(3);
      from = point.pos().y();
    }
    assertThat(way.getLast().pos()).isEqualTo(new Vec3(25.5, FLOOR, 24.5));
  }

  private void pillar(int height) {
    for (var y = FLOOR; y < FLOOR + height; y++) ground.set(new BlockPos(5, y, 20), Block.SOLID);
  }

  @ParameterizedTest
  @ValueSource(ints = {4, 5, 7})
  void aBodyOnAPillarWithNoOtherWayDownJumps(int height) {
    pillar(height);
    var top = START.plus(0, height, 0);
    var way = lead(east(6, 15), top, 5);
    assertThat(way.getLast().pos()).isEqualTo(new Vec3(15.5, FLOOR, 20.5));
    dig(7, FLOOR - 1, 21);
    lead(east(6, 15), top, 5);
    assertThat(asked).as("the same fall is as good as before").hasSize(2);
  }

  /** Four blocks cost one health, five cost two and eight cost five. */
  @ParameterizedTest
  @CsvSource({
    "4,9,true",
    "4,8,false",
    "5,10,true",
    "5,9,false",
    "7,12,true",
    "7,11,false",
    "8,20,false",
    "8,9,false"
  })
  void aBodyFallsOnlyIfItCanAffordTo(int height, int health, boolean falls) {
    pillar(height);
    var self = body(START.plus(0, height, 0), true).withHealth(health, 0);
    var scene = new Pilot.Scene(self, 5, ground.publish(), false);
    assertThat(pilot.lead(east(6, 15), scene).orElseThrow().isEmpty()).isEqualTo(!falls);
  }

  @ParameterizedTest
  @ValueSource(ints = {4, 5, 7})
  void aBodyDoesNotFallWhereItCanGetDownUnhurt(int height) {
    pillar(height);
    // Stairs, but leading away from where it is going and then back past the pillar.
    for (var down = 1; down < height; down++)
      for (var y = FLOOR; y < FLOOR + height - down; y++)
        ground.set(new BlockPos(5, y, 20 + down), Block.SOLID);
    var from = FLOOR + (double) height;
    for (var point : lead(east(6, 15), START.plus(0, height, 0), 5)) {
      assertThat(from - point.pos().y()).isLessThanOrEqualTo(3);
      from = point.pos().y();
    }
    assertThat(from).isEqualTo(FLOOR);
    assertThat(asked).as("no need to ask for a fall").hasSize(1);
  }

  @Test
  void aBodyInTheAirKeepsToItsPath() {
    lead(east(6, 15), START, 5);
    lead(east(6, 15), body(new Vec3(6.5, FLOOR + 1, 23.5), false).withVel(new Vec3(0, 0.3, 0)), 5);
    assertThat(asked).hasSize(1);
  }

  @Test
  void aBodyGettingNowhereIsLedAnotherWay() {
    var first = lead(east(6, 15), START, 5);
    List<Waypoint> next = first;
    for (var n = 0; n < 7; n++) next = lead(east(6, 15), START, 5);
    assertThat(asked).hasSize(2);
    assertThat(next.getFirst()).isNotEqualTo(first.getFirst());
  }

  @Test
  void aFarErrandIsTakenAStretchAtATime() {
    var way = lead(east(6, 55), START, 5);
    assertThat(way.getLast().pos().x()).isBetween(30.0, 34.0);
    for (var x = 10; x <= 22; x += 4) lead(east(x, 55), new Vec3(x + 0.5, FLOOR, 20.5), 25);
    assertThat(asked).as("most of the stretch is still ahead").hasSize(1);
    var rest = lead(east(28, 55), new Vec3(28.5, FLOOR, 20.5), 25);
    assertThat(rest.getLast().pos()).isEqualTo(new Vec3(55.5, FLOOR, 20.5));
  }

  @Test
  void anErrandToAPlaceBlownAwayEndsBesideIt() {
    for (var y = 0; y < FLOOR; y++) dig(15, y, 20);
    var way = lead(Errand.to(new Vec3(15.5, FLOOR, 20.5)), START, 5);
    assertThat(way.getLast().pos().distance(new Vec3(15.5, FLOOR, 20.5))).isLessThan(1.5);
  }

  @Test
  void aBodyShutInStaysWhereItIsAndDoesNotSearchEveryThought() {
    for (var dx = -1; dx <= 1; dx++)
      for (var dz = -1; dz <= 1; dz++)
        if (dx != 0 || dz != 0)
          for (var y = FLOOR; y < FLOOR + 4; y++)
            ground.set(new BlockPos(5 + dx, y, 20 + dz), Block.SOLID);
    for (var n = 0; n < 8; n++) {
      tick += 5;
      var scene = new Pilot.Scene(body(START, true), tick, ground.publish(), false);
      assertThat(pilot.lead(east(6, 15), scene).orElseThrow()).isEmpty();
    }
    assertThat(asked).as("twice, unhurt and hurt, in eight thoughts").hasSize(4);
  }
}
