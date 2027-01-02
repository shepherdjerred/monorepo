package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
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

/**
 * An enemy whom bots can see but nobody can walk to, on a field too large for a search to see all
 * of. They have posts of their own, and are to be at them.
 */
@Tag("simulation")
final class SiegeTest {
  private static final UUID ENEMY = new UUID(0, 99);
  private static final int TICKS = 1800;

  /** Further than this from its post a bot has left it. */
  private static final double AWAY = 12;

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
    };

    private final int feet;

    Refuge(int feet) {
      this.feet = feet;
    }

    abstract void build(Landscape land);

    private static BlockPos at(int x, int up, int z) {
      return new BlockPos(x, Town.GROUND + up, z);
    }
  }

  /** What came of it: the share of their time they were away, and what finding the way took. */
  private record Siege(double away, long positions, boolean shot) {}

  private static WarLab.Ground field(Consumer<Landscape> build) {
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

  private static Siege lay(Refuge refuge, boolean mapped, int bots, boolean archers) {
    var ground = mapped ? field(refuge::build) : field(land -> {});
    var land = ground.town().land().copy();
    if (!mapped) refuge.build(land);
    var battle = new SimBattle(ground.brains(), ground.survey(), land.blocks(), 1);
    var ids = new ArrayList<UUID>();
    for (var n = 0; n < bots; n++) {
      var id = battle.enlist(new BattleBots.Recruit(Side.ATTACKERS.key(), archers, 0.5)).id();
      ids.add(id);
      battle.spawn(id, new Spot(9.5 - 2 * (n / 10), Town.GROUND, 16.5 + 2 * (n % 10)));
      battle.arm(id, Armory.arms(Gear.IRON), archers ? 300 : 0);
    }
    battle.join(ENEMY, Side.DEFENDERS.key());
    battle.spawn(ENEMY, new Spot(25.5, refuge.feet, 26.5));
    battle.arm(ENEMY, Armory.arms(Gear.IRON), 0);
    var cell = new Cell(0, 1);
    var post = ground.survey().posts().getOrDefault(cell, List.of()).getFirst();
    battle.orders(
        Side.ATTACKERS.key(),
        List.of(new Order(new Order.Ground(cell, post), bots, false, Optional.empty())));
    var away = 0;
    for (var tick = 0; tick < TICKS; tick++) {
      battle.tick();
      for (var bot : battle.sightings()) {
        var feet = bot.stance().pos();
        if (ids.contains(bot.id()) && Math.hypot(feet.x() - post.x(), feet.z() - post.z()) > AWAY)
          away++;
      }
    }
    var siege =
        new Siege(
            away / (double) (TICKS * bots),
            battle.tally().ways().positions(),
            !battle.alive(ENEMY));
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
    assertThat(lay(Refuge.TOWER, true, 4, true).shot()).isTrue();
  }
}
