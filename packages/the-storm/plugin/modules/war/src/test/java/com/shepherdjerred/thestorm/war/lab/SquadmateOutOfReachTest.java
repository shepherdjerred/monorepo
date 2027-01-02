package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.sim.SimBattle;
import com.shepherdjerred.thestorm.war.domain.Side;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

/** A bot that goes along with a player who is where it cannot walk to. */
@Tag("simulation")
final class SquadmateOutOfReachTest {
  private static final UUID PLAYER = new UUID(0, 99);
  private static final int GROUND = Town.GROUND;

  /** Blocks each, of the 30 or more between the player and what its orders have it watch. */
  private static final double WITH_THEM = 12;

  private static final double BESIDE = 6;

  private static BlockPos at(int x, int y, int z) {
    return new BlockPos(x, y, z);
  }

  /** A bot that goes along with a player, on ground with something built on it. */
  private static final class Pair implements AutoCloseable {
    private final Landscape land;
    private final SimBattle battle;
    private final long before;

    private Pair(Spot bot, Spot player, Consumer<Landscape> build) {
      var ground = WarLab.Ground.of(Town.hamlet(), LabMain.SHIPPED);
      land = ground.town().land().copy();
      var size = land.bounds();
      var low = size.origin();
      land.fill(
          at(low.x(), GROUND, low.z()),
          low.offset(size.sizeX() - 1, size.sizeY() - 1, size.sizeZ() - 1),
          Stuff.AIR);
      build.accept(land);
      battle = new SimBattle(ground.brains(), ground.survey(), land.blocks(), 1);
      var id = battle.enlist(new BattleBots.Recruit(Side.ATTACKERS.key(), false, 0.5)).id();
      battle.join(PLAYER, Side.ATTACKERS.key());
      battle.spawn(id, bot);
      battle.spawn(PLAYER, player);
      var cell = new Cell(2, 1);
      var watch = ground.survey().posts().getOrDefault(cell, List.of()).getFirst();
      battle.orders(
          Side.ATTACKERS.key(),
          List.of(
              new Order(
                  new Order.Ground(cell, watch),
                  Order.Troops.behind(PLAYER, List.of(id)),
                  false,
                  Optional.empty())));
      before = land.blocks().publish().revision();
    }

    /** How far apart they are after {@code ticks} more. */
    private double apart(int ticks) {
      for (var tick = 0; tick < ticks; tick++) battle.tick();
      var ends = battle.sightings().stream().map(seen -> seen.stance().pos()).toList();
      return ends.getFirst().distance(ends.getLast());
    }

    private long worked() {
      return land.blocks().publish().revision() - before;
    }

    @Override
    public void close() {
      battle.close();
    }
  }

  @Test
  void itWaitsBelowAPlayerOnAPillarAndGoesAlongAgainOnceTheyAreDown() {
    try (var pair =
        new Pair(
            new Spot(-6.5, GROUND, 26.5),
            new Spot(0.5, GROUND + 6, 26.5),
            land -> land.fill(at(0, GROUND, 26), at(0, GROUND + 5, 26), Stuff.RUBBLE))) {
      assertThat(pair.apart(1200)).isLessThan(WITH_THEM);
      pair.battle.spawn(PLAYER, new Spot(-16.5, GROUND, 40.5));
      assertThat(pair.apart(200)).isLessThan(BESIDE);
      assertThat(pair.worked()).isZero();
    }
  }

  @Test
  void itWaitsByTheHouseAPlayerIsOnTheRoofOf() {
    try (var pair =
        new Pair(
            new Spot(-10.5, GROUND, 26.5),
            new Spot(0.5, GROUND + 6, 26.5),
            land -> {
              land.fill(at(-4, GROUND, 22), at(4, GROUND + 5, 30), Stuff.RUBBLE);
              land.fill(at(-3, GROUND, 23), at(3, GROUND + 4, 29), Stuff.AIR);
            })) {
      assertThat(pair.apart(1200)).isLessThan(WITH_THEM);
      assertThat(pair.worked()).isZero();
    }
  }

  @Test
  void itWaitsOutsideForAPlayerWhoIsWalledIn() {
    try (var pair =
        new Pair(
            new Spot(-10.5, GROUND, 26.5),
            new Spot(0.5, GROUND, 26.5),
            land -> {
              land.fill(at(-5, GROUND, 21), at(5, GROUND + 7, 31), Stuff.RUBBLE);
              land.fill(at(-4, GROUND, 22), at(4, GROUND + 7, 30), Stuff.AIR);
            })) {
      assertThat(pair.apart(1200)).isLessThan(WITH_THEM);
      assertThat(pair.worked()).isZero();
    }
  }

  @Test
  void itBuildsNoBridgeToAPlayerAcrossAGap() {
    try (var pair =
        new Pair(
            new Spot(-10.5, GROUND, 26.5),
            new Spot(6.5, GROUND, 26.5),
            land -> {
              var low = land.bounds().origin();
              land.fill(
                  at(-3, low.y(), low.z()),
                  at(3, GROUND - 1, low.z() + land.bounds().sizeZ() - 1),
                  Stuff.AIR);
            })) {
      assertThat(pair.apart(1200)).isLessThan(WITH_THEM);
      assertThat(pair.worked()).isZero();
    }
  }

  @Test
  void itDigsItselfOutOfAPitToThem() {
    try (var pair =
        new Pair(
            new Spot(-6.5, GROUND - 4, 26.5),
            new Spot(0.5, GROUND, 26.5),
            land -> land.fill(at(-8, GROUND - 4, 25), at(-6, GROUND - 1, 27), Stuff.AIR))) {
      assertThat(pair.apart(1200)).isLessThan(BESIDE);
      assertThat(pair.worked()).isPositive();
    }
  }
}
