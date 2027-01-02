package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Footways;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.sim.Puppet;
import com.shepherdjerred.thestorm.sndbots.sim.Sighting;
import com.shepherdjerred.thestorm.war.domain.Gear;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/** Each trial is what it says it is, and can be passed by somebody who digs and builds. */
final class TrialTest {

  private static final WarLab.Ground GROUND = WarLab.Ground.of(Town.hamlet(), LabMain.SHIPPED);
  private static final int TICKS = 1200;

  /** A body doing by hand what the bots should one day do by themselves. */
  private static final class Hand {
    private final Landscape land = GROUND.town().land().copy();
    private final Spot start;
    private final Puppet body;

    private Hand(Trial trial) {
      var mission = new Site(GROUND.town(), GROUND.survey().posts(), land, 1).lay(trial);
      start = mission.starts().getFirst();
      body = new Puppet(land, Site.at(start), Armory.arms(Gear.IRON));
    }

    private Stuff at(BlockPos cell) {
      return land.at(cell);
    }

    private BlockPos feet() {
      return BlockPos.of(body.at().plus(0, 0.001, 0));
    }

    private void breakAt(BlockPos cell) {
      for (var n = 0; n < TICKS && at(cell) != Stuff.AIR; n++)
        body.tick(new BodyCommand.Break(cell));
      assertThat(at(cell)).isEqualTo(Stuff.AIR);
    }

    private void walkTo(double x) {
      var goal = body.at();
      for (var n = 0; n < TICKS && Math.abs(body.at().x() - x) > 0.2; n++) {
        body.tick(
            new BodyCommand.MoveToward(new Vec3(x, body.at().y(), goal.z()), false, Hop.WALK));
      }
      body.tick(new BodyCommand.Stop());
      assertThat(body.at().x()).isCloseTo(x, within(0.5));
    }

    /** Jumps, and puts a block where its feet were. */
    private void pillar() {
      var under = feet();
      while (!body.stands()) body.tick();
      body.tick(new BodyCommand.Jump());
      for (var n = 0; n < TICKS && at(under) == Stuff.AIR; n++) {
        body.tick(new BodyCommand.Place(under));
      }
      for (var n = 0; n < TICKS && body.at().y() != under.y() + 1; n++) body.tick();
      assertThat(body.stands()).isTrue();
    }

    private void lay(BlockPos cell) {
      for (var n = 0; n < TICKS && at(cell) != Stuff.RUBBLE; n++) {
        body.tick(new BodyCommand.Place(cell));
      }
      assertThat(at(cell)).isEqualTo(Stuff.RUBBLE);
    }

    /** Lays a floor eastwards, a block at a time, until there is one. */
    private void bridge() {
      for (var n = 0; n < TICKS; n++) {
        var next = feet().offset(1, -1, 0);
        if (at(next) == Stuff.AIR || at(next) == Stuff.WATER) {
          lay(next);
        } else if (at(feet().down()) != Stuff.RUBBLE && body.at().x() > start.x() + 6) {
          return;
        }
        walkTo(feet().x() + 1.5);
      }
    }
  }

  @Test
  void aPitIsLeftByPilingUpBlocks() {
    var hand = new Hand(Trial.PIT);
    hand.pillar();
    hand.pillar();
    hand.pillar();
    hand.lay(hand.feet().offset(1, -1, 0));
    hand.walkTo(hand.start.x() + 2);
    assertThat(hand.body.at().y()).isEqualTo(Town.GROUND);
    assertThat(hand.body.seconds()).isLessThan(10);
  }

  @Test
  void aStoneCellIsLeftByDiggingThroughItsWall() {
    var hand = new Hand(Trial.WALLED);
    var wall = BlockPos.of(Site.at(hand.start)).offset(2, 0, 0);
    hand.breakAt(wall);
    hand.breakAt(wall.up());
    var mining = hand.body.seconds();
    hand.walkTo(hand.start.x() + 3);
    assertThat(hand.body.seconds()).isLessThan(mining + 5);
  }

  @Test
  @Tag("simulation")
  void theTimeToMineOutOfAStoneCellIsWhatItTakesByHand() {
    var hand = new Hand(Trial.WALLED);
    var wall = BlockPos.of(Site.at(hand.start)).offset(2, 0, 0);
    hand.breakAt(wall);
    hand.breakAt(wall.up());
    var run = new TrialRun(GROUND, Trial.WALLED, 1).run();
    assertThat(run.quarrying()).isEqualTo(hand.body.seconds());
  }

  @Test
  void aTrenchIsCrossedByABridge() {
    var hand = new Hand(Trial.TRENCH);
    hand.bridge();
    assertThat(hand.body.at().x()).isGreaterThan(hand.start.x() + 4 + 4);
    assertThat(hand.body.at().y()).isEqualTo(Town.GROUND);
    assertThat(hand.body.seconds()).isLessThan(20);
    assertThat(hand.body.work().blocks()).isEqualTo(16 - 4);
  }

  @Test
  void aRiverIsCrossedByABridge() {
    var hand = new Hand(Trial.RIVER);
    hand.bridge();
    assertThat(hand.body.at().x()).isGreaterThan(hand.start.x() + 4 + 6);
    assertThat(hand.body.at().y()).isEqualTo(Town.GROUND);
    assertThat(hand.body.seconds()).isLessThan(45);
    assertThat(hand.body.work().blocks()).isEqualTo(16 - 6);
  }

  /** Water can be swum, so a river is no obstacle to somebody on foot. */
  @ParameterizedTest
  @EnumSource(Trial.class)
  void onlyThreeTrialsHaveNoWayOnFoot(Trial trial) {
    var shut = List.of(Trial.PIT, Trial.WALLED, Trial.TRENCH).contains(trial);
    assertThat(new TrialRun(GROUND, trial, 2).best().isPresent()).isEqualTo(!shut);
  }

  @Test
  @Tag("simulation")
  void aWalkIsMeasuredAgainstTheBestWay() {
    var result = new TrialRun(GROUND, Trial.WALK, 1).run();
    assertThat(result.trips()).hasSize(1);
    var trip = result.trips().getFirst();
    var best = trip.best().orElseThrow();
    assertThat(trip.blocks()).isBetween(best.blocks() * 0.98, best.blocks() * 2);
    assertThat(best.seconds()).isGreaterThanOrEqualTo(best.blocks() / 5.61);
    assertThat(result.trouble().toil().needless()).isZero();
  }

  /**
   * The last of a side in a bomb match creeps; one alone in a battle is not the last of anything.
   */
  @Test
  @Tag("simulation")
  void oneSentAloneRuns() {
    var trip = new TrialRun(GROUND, Trial.WALK, 1).run().trips().getFirst();
    var walking = 4.3;
    assertThat(trip.blocks() / trip.seconds()).isGreaterThan(walking * 1.1);
  }

  /** Whoever keeps a position paces about it, and has arrived for all that. */
  @Test
  void aPositionIsReachedByWhoeverKeepsToItMovingOrNot() {
    var land = GROUND.town().land().copy();
    var mission = new Site(GROUND.town(), GROUND.survey().posts(), land, 1).lay(Trial.WALK);
    var post = Site.at(mission.post());
    assertThat(mission.through().test(seen(post, Sighting.Activity.MOVING, true))).isTrue();
    assertThat(mission.through().test(seen(post, Sighting.Activity.HOLDING, true))).isTrue();
    assertThat(mission.through().test(seen(post, Sighting.Activity.HOLDING, false))).isFalse();
    var start = Site.at(mission.starts().getFirst());
    assertThat(mission.through().test(seen(start, Sighting.Activity.HOLDING, true))).isFalse();
  }

  private static Sighting seen(Vec3 at, Sighting.Activity activity, boolean posted) {
    return new Sighting(
        new UUID(0, 0),
        "attackers",
        new Sighting.Stance(at, 0),
        new Sighting.Condition(true, 20, activity, posted));
  }

  /** Or the bars would ask for more than a body can do. */
  @Test
  void theBestWayCanBeRunInAboutItsTime() {
    var run = new TrialRun(GROUND, Trial.WALK, 3);
    var from = run.mission().starts().getFirst();
    var best = run.best().orElseThrow();
    var body = new Puppet(GROUND.town().land().copy(), Site.at(from), Armory.arms(Gear.IRON));
    for (var step : best.way()) {
      for (var n = 0; n < 60 && body.at().horizontalDistance(step.pos()) > 0.4; n++) {
        var move = new BodyCommand.MoveToward(step.pos(), true, step.hop());
        if (step.hop() == Hop.WALK || step.hop() == Hop.DROP || !body.stands()) body.tick(move);
        else body.tick(move, new BodyCommand.Jump());
      }
      assertThat(body.at().horizontalDistance(step.pos())).as("to %s", step).isLessThan(0.5);
    }
    assertThat(body.seconds()).isBetween(best.seconds() * 0.95, best.seconds() * 1.1);
  }

  @Test
  void theBestWayGoesStraightAcrossOpenGroundAndRoundAWall() {
    var land = new Landscape(new GridBounds(new BlockPos(0, 62, 0), 32, 6, 32));
    land.fill(new BlockPos(0, 62, 0), new BlockPos(31, 63, 31), Stuff.EARTH);
    var from = new Vec3(4.5, 64, 10.5);
    var to = new Vec3(24.5, 64, 17.5);
    var straight = Math.hypot(20, 7);
    assertThat(Footways.over(land.blocks()).best(from, to).orElseThrow().blocks())
        .isBetween(straight - 0.001, straight * 1.005);
    land.wall(new BlockPos(14, 64, 4), new BlockPos(14, 64, 31), 3);
    assertThat(Footways.over(land.blocks()).best(from, to).orElseThrow().blocks())
        .isBetween(straight + 8, straight + 9);
    land.wall(new BlockPos(14, 64, 0), new BlockPos(14, 64, 31), 3);
    assertThat(Footways.over(land.blocks()).best(from, to)).isEmpty();
  }

  @Test
  void diggingIsNeedlessOnlyWithAWayOnFoot() {
    var land = GROUND.town().land().copy();
    var inside = new Site(GROUND.town(), GROUND.survey().posts(), land, 1).lay(Trial.WALLED);
    var at = Site.at(inside.starts().getFirst());
    var works =
        new Groundwork(land, bot -> new Groundwork.Errand(at, List.of(Site.at(inside.post()))));
    var wall = BlockPos.of(at).offset(2, 0, 0);
    var bot = new UUID(0, 0);
    works.dug(wall, bot);
    works.dug(wall.up(), bot);
    assertThat(works.toil(1)).isEqualTo(new Toil(1, 2, 0, 0));
    works.dug(wall.offset(0, 0, 1), bot);
    works.built(wall.offset(3, 0, 0), bot);
    assertThat(works.toil(1)).isEqualTo(new Toil(1, 3, 1, 2));
  }
}
