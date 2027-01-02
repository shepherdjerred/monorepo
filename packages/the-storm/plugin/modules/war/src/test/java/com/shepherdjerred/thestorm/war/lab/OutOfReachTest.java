package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.sim.SimBattle;
import com.shepherdjerred.thestorm.war.domain.Side;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * Places nobody can get to, on a bot's way or at its end. A bot that wanders about them is never
 * stuck nor frozen, so what counts is how long it spends where it was sent.
 */
@Tag("simulation")
final class OutOfReachTest {
  private static final Cell FAR = new Cell(2, 1);
  private static final Spot WEST = new Spot(-6.5, Town.GROUND, 26.5);

  /** Of the platform the bridge leads from. */
  private static final int DECK = 73;

  private static final WarLab.Ground FIELD = ground(land -> {});

  private static BlockPos at(int x, int y, int z) {
    return new BlockPos(x, y, z);
  }

  /** The hamlet with its houses gone and something else built. */
  private static WarLab.Ground ground(Consumer<Landscape> build) {
    var town = Town.hamlet();
    var land = town.land().copy();
    var low = land.bounds().origin();
    var size = at(land.bounds().sizeX(), land.bounds().sizeY(), land.bounds().sizeZ());
    land.fill(
        at(low.x(), Town.GROUND, low.z()),
        low.offset(size.x() - 1, size.y() - 1, size.z() - 1),
        Stuff.AIR);
    build.accept(land);
    return WarLab.Ground.of(new Town("made", land, town.field(), town.area()), LabMain.SHIPPED);
  }

  /** Four walls too high to jump. */
  private static void ring(Landscape land, BlockPos low, BlockPos high) {
    var top = high.y();
    land.fill(low, at(high.x(), top, low.z()), Stuff.RUBBLE);
    land.fill(low, at(low.x(), top, high.z()), Stuff.RUBBLE);
    land.fill(at(low.x(), low.y(), high.z()), high, Stuff.RUBBLE);
    land.fill(at(high.x(), low.y(), low.z()), high, Stuff.RUBBLE);
  }

  /** A bridge east from a platform to stairs, and a long way down from it to the west. */
  private static void bridge(Landscape land) {
    land.fill(at(0, DECK, 24), at(4, DECK, 28), Stuff.RUBBLE);
    land.fill(at(-20, DECK, 26), at(36, DECK, 26), Stuff.RUBBLE);
    for (var step = 0; step < 9; step++) {
      land.fill(at(36, Town.GROUND, 27 + step), at(36, DECK - 1 - step, 27 + step), Stuff.RUBBLE);
      land.fill(at(-21 - step, Town.GROUND, 26), at(-21 - step, DECK - 1 - step, 26), Stuff.RUBBLE);
    }
  }

  /** One bot sent to a post over ground that has just changed. */
  private static final class Sent {
    private final Landscape land;
    private final SimBattle battle;
    private final UUID bot;
    private final Vec3 post;

    private Sent(WarLab.Ground ground, Spot from, Consumer<Landscape> change) {
      land = ground.town().land().copy();
      battle = new SimBattle(ground.brains(), ground.survey(), land.blocks(), 1);
      bot = battle.enlist(new BattleBots.Recruit(Side.ATTACKERS.key(), false, 0.5)).id();
      battle.spawn(bot, from);
      for (var tick = 0; tick < 5; tick++) battle.tick();
      change.accept(land);
      var spot = ground.survey().posts().getOrDefault(FAR, List.of()).getFirst();
      post = new Vec3(spot.x(), spot.y(), spot.z());
      battle.orders(
          Side.ATTACKERS.key(),
          List.of(new Order(new Order.Ground(FAR, spot), 1, false, Optional.empty())));
    }

    private Vec3 feet() {
      return battle.sightings().getFirst().stance().pos();
    }

    /** How many of the next {@code ticks} it spends within {@code reach} of its post. */
    private int near(double reach, int ticks) {
      var near = 0;
      for (var tick = 0; tick < ticks; tick++) {
        battle.tick();
        if (feet().distance(post) <= reach) near++;
      }
      return near;
    }
  }

  @Test
  void aSealedBuildingOnTheWayIsPassed() {
    var sent =
        new Sent(
            FIELD, WEST, land -> ring(land, at(18, Town.GROUND, 18), at(21, Town.GROUND + 7, 28)));
    assertThat(sent.near(4, 2400)).as("at %s", sent.feet()).isGreaterThan(2000);
  }

  @Test
  void anIslandInARingCraterIsPassed() {
    var sent =
        new Sent(
            FIELD,
            WEST,
            land -> {
              land.fill(at(10, 60, 12), at(26, 63, 34), Stuff.AIR);
              land.fill(at(14, 60, 16), at(22, 63, 30), Stuff.RUBBLE);
            });
    assertThat(sent.near(4, 2400)).as("at %s", sent.feet()).isGreaterThan(2000);
  }

  @ParameterizedTest
  @CsvSource({"20,20", "15,16", "26,27", "24,30"})
  void aPierOfABrokenBridgeIsNotMadeFor(int from, int to) {
    var sent =
        new Sent(
            ground(OutOfReachTest::bridge),
            new Spot(2.5, DECK + 1, 26.5),
            land -> {
              land.fill(at(8, DECK, 26), at(from - 1, DECK, 26), Stuff.AIR);
              land.fill(at(to + 1, DECK, 26), at(36, DECK, 26), Stuff.AIR);
            });
    assertThat(sent.near(4, 2400)).as("at %s", sent.feet()).isGreaterThan(1500);
  }

  @Test
  void aBotDigsItsWayIntoASealedPost() {
    var sent =
        new Sent(
            FIELD, WEST, land -> ring(land, at(31, Town.GROUND, 15), at(40, Town.GROUND + 7, 24)));
    assertThat(sent.near(3, 800)).as("at %s", sent.feet()).isGreaterThan(300);
  }

  /** 30 a side is as much as a small search sees all of. */
  @ParameterizedTest
  @ValueSource(ints = {30, 38, 44})
  void aBotOnGroundCutOffByATrenchDropsInAndClimbsOut(int across) {
    var low = at(-7 - across / 2, Town.GROUND - 4, 26 - across / 2);
    var high = at(low.x() + across - 1, Town.GROUND - 1, low.z() + across - 1);
    var sent =
        new Sent(
            FIELD,
            WEST,
            land -> {
              land.fill(low.offset(-4, 0, -4), high.offset(4, 0, 4), Stuff.AIR);
              land.fill(low, high, Stuff.RUBBLE);
              for (var z = low.z(); z <= high.z(); z += 4)
                for (var step = 0; step < 3; step++)
                  land.fill(
                      at(high.x() + 4 - step, low.y(), z),
                      at(high.x() + 4 - step, high.y() - 1 - step, z),
                      Stuff.RUBBLE);
            });
    assertThat(sent.near(4, 1500)).as("at %s", sent.feet()).isGreaterThan(900);
  }

  @ParameterizedTest
  @ValueSource(ints = {8, 12})
  void aBotOnAPillarItCannotAffordToFallFromDigsItselfDown(int height) {
    var top = Town.GROUND + height;
    var pillared =
        ground(land -> land.fill(at(0, Town.GROUND, 26), at(0, top - 1, 26), Stuff.RUBBLE));
    var sent = new Sent(pillared, new Spot(0.5, top, 26.5), land -> {});
    assertThat(sent.near(4, 1200)).as("at %s", sent.feet()).isGreaterThan(600);
  }

  @Test
  void aBotBridgesATrenchThatCutsTheFieldInTwo() {
    var low = FIELD.town().land().bounds().origin();
    var size = FIELD.town().land().bounds().sizeZ();
    var sent =
        new Sent(
            FIELD,
            WEST,
            land ->
                land.fill(
                    at(6, low.y(), low.z()),
                    at(12, Town.GROUND - 1, low.z() + size - 1),
                    Stuff.AIR));
    assertThat(sent.near(4, 1200)).as("at %s", sent.feet()).isGreaterThan(600);
  }

  /** A blast of power 10, where nobody is, every five seconds. */
  @Test
  void aBotThatIsCutOffDigsOnThroughShellingElsewhere() {
    var low = FIELD.town().land().bounds().origin();
    var size = FIELD.town().land().bounds().sizeZ();
    var sent =
        new Sent(
            FIELD,
            WEST,
            land -> {
              var wall = at(8, Town.GROUND, low.z());
              land.wall(wall, wall.offset(0, 0, size - 1), 8);
            });
    var near = 0;
    for (var shell = 0; shell < 12; shell++) {
      var z = (int) WEST.z() + (shell % 2 == 0 ? -14 : 14);
      sent.land.crater(
          at((int) WEST.x() + shell % 5, Town.GROUND - 1, z), 10 * Course.Shelling.HOLE_PER_POWER);
      near += sent.near(4, 100);
    }
    assertThat(near).as("at %s", sent.feet()).isGreaterThan(600);
  }

  private static long air(Landscape land, BlockPos low, BlockPos high) {
    var now = land.blocks().publish();
    return land.within(low, high).stream().filter(cell -> now.at(cell).equals(Block.AIR)).count();
  }

  @Test
  void aSquadMakesOneHoleInAWall() {
    var land = FIELD.town().land().copy();
    var battle = new SimBattle(FIELD.brains(), FIELD.survey(), land.blocks(), 1);
    var bounds = land.bounds();
    for (var n = 0; n < 5; n++) {
      var bot = battle.enlist(new BattleBots.Recruit(Side.ATTACKERS.key(), false, 0.5)).id();
      battle.spawn(bot, new Spot(WEST.x(), WEST.y(), WEST.z() - 4 + 2 * n));
    }
    var wall = at(8, Town.GROUND, bounds.origin().z());
    var end = wall.offset(0, 0, bounds.sizeZ() - 1);
    land.wall(wall, end, 8);
    var spot = FIELD.survey().posts().getOrDefault(FAR, List.of()).getFirst();
    battle.orders(
        Side.ATTACKERS.key(),
        List.of(new Order(new Order.Ground(FAR, spot), 5, false, Optional.empty())));
    for (var tick = 0; tick < 1200; tick++) battle.tick();
    assertThat(battle.sightings())
        .allSatisfy(bot -> assertThat(bot.stance().pos().x()).isGreaterThan(9));
    assertThat(air(land, wall, end.offset(0, 7, 0))).as("blocks out of the wall").isBetween(1L, 3L);
  }

  /** An enemy walled in with a window to be seen through is not dug out. */
  @Test
  void nobodyDigsAfterAnEnemy() {
    var land = FIELD.town().land().copy();
    var battle = new SimBattle(FIELD.brains(), FIELD.survey(), land.blocks(), 1);
    var bot = battle.enlist(new BattleBots.Recruit(Side.ATTACKERS.key(), false, 0.5)).id();
    var enemy = battle.enlist(new BattleBots.Recruit(Side.DEFENDERS.key(), false, 0.5)).id();
    var low = at(0, Town.GROUND, 20);
    var high = at(8, Town.GROUND + 7, 32);
    var inside = new Spot(4.5, Town.GROUND, 26.5);
    battle.spawn(bot, WEST);
    battle.spawn(enemy, inside);
    ring(land, low, high);
    land.fill(at(0, Town.GROUND + 1, 22), at(0, Town.GROUND + 1, 30), Stuff.AIR);
    var before = air(land, low, high);
    var cell = Cell.at((int) Math.floor(WEST.x()), (int) Math.floor(WEST.z()));
    battle.orders(
        Side.ATTACKERS.key(),
        List.of(new Order(new Order.Ground(cell, inside), 1, false, Optional.empty())));
    for (var tick = 0; tick < 1200; tick++) battle.tick();
    assertThat(air(land, low, high)).isEqualTo(before);
  }
}
