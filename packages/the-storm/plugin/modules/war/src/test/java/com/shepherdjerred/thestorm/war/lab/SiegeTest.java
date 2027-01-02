package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.sim.SimBattle;
import com.shepherdjerred.thestorm.war.domain.Gear;
import com.shepherdjerred.thestorm.war.domain.Side;
import java.util.ArrayList;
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
 * An enemy whom bots can see but nobody can walk to, on a field too large for a search to see all
 * of. They have posts of their own, and are to be at them.
 */
@Tag("simulation")
final class SiegeTest {
  private static final UUID ENEMY = new UUID(0, 99);
  private static final int TICKS = 1800;
  private static final int BLAST = 600;

  /** How long after it they may take to get in: 100 more than when every bot looked for itself. */
  private static final int SOON = 242;

  /** Further than this from its post a bot has left it. */
  private static final double AWAY = 12;

  /** As near to the enemy as one comes to hit them. */
  private static final double BESIDE = 2;

  /** Where the enemy is. */
  enum Refuge {
    /** With a window. */
    ROOM(Town.GROUND) {
      @Override
      void build(Landscape land) {
        land.fill(at(22, 0, 23), at(28, 4, 29), Stuff.RUBBLE);
        land.fill(at(23, 0, 24), at(27, 3, 28), Stuff.AIR);
        land.fill(at(22, 1, 24), at(22, 1, 28), Stuff.AIR);
      }
    },
    TOWER(Town.GROUND + 12) {
      @Override
      void build(Landscape land) {
        land.fill(at(24, 0, 25), at(26, 11, 27), Stuff.RUBBLE);
      }
    },
    /** One can drop into it once its roof is gone, and not get out again. */
    CELLAR(Town.GROUND - 3) {
      @Override
      void build(Landscape land) {
        land.fill(at(22, -3, 23), at(28, -2, 29), Stuff.AIR);
        land.fill(at(22, -1, 23), at(28, -1, 29), Stuff.RUBBLE);
      }

      @Override
      void blow(Landscape land) {
        land.fill(at(22, -1, 23), at(28, -1, 29), Stuff.AIR);
      }
    };

    private final int feet;

    Refuge(int feet) {
      this.feet = feet;
    }

    abstract void build(Landscape land);

    /** What a blast does to it. */
    void blow(Landscape land) {}

    private static BlockPos at(int x, int up, int z) {
      return new BlockPos(x, Town.GROUND + up, z);
    }
  }

  /**
   * What came of it.
   *
   * @param away the share of their time they were away from their posts
   * @param positions what finding the way took
   * @param dead whether the enemy was killed
   * @param reached how long after the blast a bot was by the enemy
   */
  private record Siege(double away, long positions, boolean dead, int reached) {}

  /** Flat ground with something built on it, and a map that shows it. */
  static WarLab.Ground field(Consumer<Landscape> build) {
    var town = Town.hamlet();
    var land = town.land().copy();
    var size = land.bounds();
    var low = size.origin();
    land.fill(
        new BlockPos(low.x(), Town.GROUND, low.z()),
        low.offset(size.sizeX() - 1, size.sizeY() - 1, size.sizeZ() - 1),
        Stuff.AIR);
    build.accept(land);
    return WarLab.Ground.of(new Town("made", land, town.field(), town.area()), LabMain.SHIPPED);
  }

  private static List<Vec3> places(SimBattle battle, List<UUID> bots) {
    return battle.sightings().stream()
        .filter(seen -> bots.contains(seen.id()))
        .map(seen -> seen.stance().pos())
        .toList();
  }

  private static List<UUID> muster(SimBattle battle, int bots, boolean archers) {
    var ids = new ArrayList<UUID>();
    for (var n = 0; n < bots; n++) {
      var id = battle.enlist(new BattleBots.Recruit(Side.ATTACKERS.key(), archers, 0.5)).id();
      ids.add(id);
      battle.spawn(id, new Spot(9.5 - 2 * (n / 10), Town.GROUND, 16.5 + 2 * (n % 10)));
      battle.arm(id, Armory.arms(Gear.IRON), archers ? 300 : 0);
    }
    return ids;
  }

  private static Siege lay(Refuge refuge, boolean mapped, int bots, boolean archers) {
    var ground = mapped ? field(refuge::build) : field(land -> {});
    var land = ground.town().land().copy();
    if (!mapped) refuge.build(land);
    var battle = new SimBattle(ground.brains(), ground.survey(), land.blocks(), 1);
    var ids = muster(battle, bots, archers);
    battle.join(ENEMY, Side.DEFENDERS.key());
    var enemy = new Vec3(25.5, refuge.feet, 26.5);
    battle.spawn(ENEMY, new Spot(enemy.x(), enemy.y(), enemy.z()));
    battle.arm(ENEMY, Armory.arms(Gear.IRON), 0);
    var cell = new Cell(0, 1);
    var post = ground.survey().posts().getOrDefault(cell, List.of()).getFirst();
    battle.orders(
        Side.ATTACKERS.key(),
        List.of(new Order(new Order.Ground(cell, post), bots, false, Optional.empty())));
    var away = 0;
    var reached = Integer.MAX_VALUE;
    for (var tick = 0; tick < TICKS; tick++) {
      if (tick == BLAST) refuge.blow(land);
      battle.tick();
      for (var feet : places(battle, ids)) {
        if (Math.hypot(feet.x() - post.x(), feet.z() - post.z()) > AWAY) away++;
        if (feet.distance(enemy) < BESIDE) reached = Math.min(reached, tick - BLAST);
      }
    }
    var siege =
        new Siege(
            away / (double) (TICKS * bots),
            battle.tally().ways().positions(),
            !battle.alive(ENEMY),
            reached);
    battle.close();
    return siege;
  }

  @ParameterizedTest
  @CsvSource({
    "ROOM, true, 4", "TOWER, true, 4", "ROOM, false, 4", "TOWER, false, 4",
    "ROOM, true, 20", "TOWER, true, 20", "ROOM, false, 20", "TOWER, false, 20"
  })
  void botsKeepToTheirPosts(Refuge refuge, boolean mapped, int bots) {
    assertThat(lay(refuge, mapped, bots, false).away()).isLessThan(0.1);
  }

  /** Three times what it took when bots went by the map alone: 1,503 at the least, and 66,604. */
  @ParameterizedTest
  @CsvSource({"4, 4500", "20, 199800"})
  void theMapSavesThemLookingEverywhereForAWayIn(int bots, long most) {
    assertThat(lay(Refuge.ROOM, true, bots, false).positions()).isLessThan(most);
  }

  @Test
  void archersShootWhomTheyCannotReach() {
    assertThat(lay(Refuge.TOWER, true, 4, true).dead()).isTrue();
  }

  /** The map goes on saying that there is no way in, and whoever is in there cannot get out. */
  @ParameterizedTest
  @ValueSource(ints = {4, 20})
  void botsGoInOnceABlastHasOpenedTheRoof(int bots) {
    var siege = lay(Refuge.CELLAR, true, bots, false);
    assertThat(siege.reached()).isBetween(0, SOON);
    assertThat(siege.dead()).isTrue();
  }
}
