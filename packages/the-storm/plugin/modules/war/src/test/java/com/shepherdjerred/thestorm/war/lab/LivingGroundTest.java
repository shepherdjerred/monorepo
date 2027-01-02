package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.Cube;
import com.shepherdjerred.thestorm.sndbots.sim.SimBattle;
import com.shepherdjerred.thestorm.war.domain.Gear;
import com.shepherdjerred.thestorm.war.domain.Side;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Bodies meet changed ground at once, and find their way over it. */
final class LivingGroundTest {

  private static final WarLab.Ground GROUND = WarLab.Ground.of(Town.hamlet(), LabMain.SHIPPED);
  private static final Spot STREET = new Spot(2.5, Town.GROUND, 26.5);
  private static final Cell FAR = new Cell(2, 1);

  private final Landscape land = GROUND.town().land().copy();
  private final SimBattle battle =
      new SimBattle(GROUND.brains(), GROUND.survey(), land.blocks(), 1);
  private final UUID bot =
      battle.enlist(new BattleBots.Recruit(Side.ATTACKERS.key(), false, 0.5)).id();

  private Vec3 at() {
    return battle.sightings().getFirst().stance().pos();
  }

  private void run(int ticks) {
    for (var n = 0; n < ticks; n++) battle.tick();
  }

  private void sendFar() {
    var watch = GROUND.survey().posts().getOrDefault(FAR, List.of()).getFirst();
    battle.orders(
        Side.ATTACKERS.key(),
        List.of(new Order(new Order.Ground(FAR, watch), 1, false, Optional.empty())));
  }

  /** Has {@code side} hold the ground it is on and look towards {@code watch}. */
  private void hold(Side side, Spot watch) {
    battle.orders(
        side.key(),
        List.of(new Order(new Order.Ground(new Cell(0, 1), watch), 1, false, Optional.empty())));
  }

  @Test
  @Tag("simulation")
  void aBotWalksToWhereItIsSent() {
    battle.spawn(bot, STREET);
    sendFar();
    run(500);
    assertThat(Cell.at((int) at().x(), (int) at().z())).isEqualTo(FAR);
    assertThat(battle.tally().trouble().stuckTicks()).isZero();
  }

  @Test
  void aBotFallsIntoACraterTheMomentItOpensUnderIt() {
    battle.spawn(bot, STREET);
    run(5);
    assertThat(at().y()).isEqualTo(Town.GROUND);
    land.crater(BlockPos.of(at()), 3);
    run(15);
    assertThat(at().y()).isLessThan(Town.GROUND - 1);
  }

  @Test
  @Tag("simulation")
  void enemiesInTheSameCraterFight() {
    var enemy = battle.enlist(new BattleBots.Recruit(Side.DEFENDERS.key(), false, 0.5)).id();
    var depth = Town.GROUND - 4;
    land.fill(new BlockPos(1, depth, 20), new BlockPos(9, Town.GROUND - 1, 28), Stuff.AIR);
    var west = new Spot(2.5, depth, 24.5);
    var east = new Spot(8.5, depth, 24.5);
    battle.spawn(bot, west);
    battle.spawn(enemy, east);
    for (var id : List.of(bot, enemy)) battle.arm(id, Armory.arms(Gear.IRON), 0);
    hold(Side.ATTACKERS, east);
    hold(Side.DEFENDERS, west);
    run(450);
    assertThat(battle.alive(bot) && battle.alive(enemy)).as("both alive").isFalse();
  }

  @Test
  void whatBotsCanReadOfTheGroundFollowsIt() {
    var blocks = battle.blocks();
    var before = blocks.get();
    var middle = new BlockPos(2, Town.GROUND - 1, 26);
    land.crater(middle, 3);
    run(1);
    var after = blocks.get();
    assertThat(before.at(middle)).isEqualTo(Block.SOLID);
    assertThat(after.at(middle)).isEqualTo(Block.AIR);
    assertThat(after.changedSince(before.revision())).contains(Cube.of(middle));
  }

  @ParameterizedTest
  @Tag("simulation")
  @ValueSource(doubles = {1, 2, 3, 4})
  void aBotClimbsOutOfACraterAndGoesOnItsWay(double radius) {
    battle.spawn(bot, STREET);
    run(5);
    land.crater(BlockPos.of(at()), radius);
    sendFar();
    run(600);
    assertThat(Cell.at((int) at().x(), (int) at().z())).isEqualTo(FAR);
    assertThat(battle.tally().trouble().stuckTicks()).isZero();
  }

  @Test
  @Tag("simulation")
  void aBotGoesRoundAWallItsMapHasNot() {
    battle.spawn(bot, STREET);
    var low = new BlockPos(8, Town.GROUND, (int) STREET.z() - 6);
    land.wall(low, low.offset(0, 0, 12), 8);
    sendFar();
    run(600);
    assertThat(Cell.at((int) at().x(), (int) at().z())).isEqualTo(FAR);
  }

  @Test
  @Tag("simulation")
  void aWallRightAcrossTheTownStopsABotThatCannotDig() {
    battle.spawn(bot, STREET);
    var low = new BlockPos(8, Town.GROUND, land.bounds().origin().z());
    land.wall(low, low.offset(0, 0, land.bounds().sizeZ() - 1), 8);
    sendFar();
    run(600);
    assertThat(at().x()).isLessThan(8);
  }

  @Test
  void aBotFloatsInAFlood() {
    battle.spawn(bot, STREET);
    var at = BlockPos.of(new Vec3(STREET.x(), STREET.y(), STREET.z()));
    land.fill(at.offset(-3, -6, -3), at.offset(3, -1, 3), Stuff.AIR);
    land.flood(at.offset(-3, -6, -3), at.offset(3, -1, 3));
    run(100);
    assertThat(at().y()).isBetween(Town.GROUND - 2.0, Town.GROUND + 0.5);
  }
}
