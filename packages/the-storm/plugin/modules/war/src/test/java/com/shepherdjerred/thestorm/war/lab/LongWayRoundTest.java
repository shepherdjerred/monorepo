package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.sim.SimBattle;
import com.shepherdjerred.thestorm.war.domain.Side;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

/**
 * Walls right across the field, one behind another, each open only at one end and not the same one
 * as the next. The way is much too long for a bot's own search to see; only the map knows it.
 */
@Tag("simulation")
final class LongWayRoundTest {
  private static final int BOTS = 12;
  private static final int[] WALLS = {-4, 12, 28};
  private static final int OPENING = 5;
  private static final int TOP = Town.GROUND + 7;

  private static final WarLab.Ground FIELD = field();

  private static WarLab.Ground field() {
    var town = Town.hamlet();
    var land = town.land().copy();
    wall(land, true);
    return WarLab.Ground.of(new Town("walled", land, town.field(), town.area()), LabMain.SHIPPED);
  }

  /** Builds every wall anew, the first open at its far end or its near one. */
  private static void wall(Landscape land, boolean farFirst) {
    var low = land.bounds().origin().z();
    var high = low + land.bounds().sizeZ() - 1;
    var far = farFirst;
    for (var x : WALLS) {
      var opening = far ? high - OPENING + 1 : low;
      land.fill(at(x, Town.GROUND, low), at(x, TOP, high), Stuff.RUBBLE);
      land.fill(at(x, Town.GROUND, opening), at(x, TOP, opening + OPENING - 1), Stuff.AIR);
      far = !far;
    }
  }

  private static BlockPos at(int x, int y, int z) {
    return new BlockPos(x, y, z);
  }

  /** A post for each bot in the two columns of chunks furthest east. */
  private static List<Order> orders() {
    var east = FIELD.town().area().to().x();
    var cells =
        FIELD.survey().posts().entrySet().stream()
            .filter(entry -> entry.getKey().x() == east || entry.getKey().x() == east - 1)
            .filter(entry -> FIELD.town().area().from().z() <= entry.getKey().z())
            .filter(entry -> entry.getKey().z() <= FIELD.town().area().to().z())
            .sorted(Comparator.comparingInt(entry -> entry.getKey().x() * 100 + entry.getKey().z()))
            .toList();
    var orders = new ArrayList<Order>();
    for (var n = 0; orders.size() < BOTS; n++) {
      var cell = cells.get(n % cells.size());
      var post = cell.getValue().get(n / cells.size());
      orders.add(new Order(new Order.Ground(cell.getKey(), post), 1, false, Optional.of(post)));
    }
    return orders;
  }

  /** Where those are who have not taken up their posts within {@code ticks} of the change. */
  private static List<Vec3> missing(int ticks, Consumer<Landscape> change) {
    var land = FIELD.town().land().copy();
    var battle = new SimBattle(FIELD.brains(), FIELD.survey(), land.blocks(), 1);
    var middle = (FIELD.town().area().to().z() + 1) / 2 * 16;
    for (var n = 0; n < BOTS; n++) {
      var recruit = new BattleBots.Recruit(Side.ATTACKERS.key(), false, 0.5);
      var from = new Spot(-29.5 + n % 2, Town.GROUND, middle - 5.5 + n);
      battle.spawn(battle.enlist(recruit).id(), from);
    }
    change.accept(land);
    battle.orders(Side.ATTACKERS.key(), orders());
    Set<UUID> there = new HashSet<>();
    for (var tick = 0; tick < ticks && there.size() < BOTS; tick++) {
      battle.tick();
      for (var bot : battle.sightings()) if (bot.condition().posted()) there.add(bot.id());
    }
    battle.close();
    return battle.sightings().stream()
        .filter(bot -> !there.contains(bot.id()))
        .map(bot -> bot.stance().pos())
        .toList();
  }

  @Test
  void everyoneGetsPastAsSoonAsWhenTheyFollowedTheMap() {
    assertThat(missing(1884, land -> {})).isEmpty();
  }

  @Test
  void nobodyIsHeldUpByAMapThatIsWrongAboutEveryWall() {
    assertThat(missing(3600, land -> wall(land, false))).isEmpty();
  }
}
