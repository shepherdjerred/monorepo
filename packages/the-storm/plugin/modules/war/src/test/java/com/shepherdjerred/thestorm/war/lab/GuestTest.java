package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.sim.Sighting;
import com.shepherdjerred.thestorm.sndbots.sim.SimBattle;
import com.shepherdjerred.thestorm.war.domain.Conquest;
import com.shepherdjerred.thestorm.war.domain.Gear;
import com.shepherdjerred.thestorm.war.domain.Headcount;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Tile;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.SplittableRandom;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** The lab's player is in the battle as much as a real one is. */
final class GuestTest {

  private static final WarLab.Ground GROUND = WarLab.Ground.of(Town.hamlet(), LabMain.SHIPPED);
  private static final Spot STREET = new Spot(2.5, Town.GROUND, 26.5);
  private static final Tile HERE = Tile.at(2, 26);

  private final SimBattle battle =
      new SimBattle(GROUND.brains(), GROUND.survey(), GROUND.town().land().copy().blocks(), 1);
  private final Guest guest =
      new Guest(
          GROUND,
          battle,
          new Conquest(List.of(HERE), List.of(HERE), 20, 0.5),
          new SplittableRandom(1));

  private UUID stand(Side side, double away) {
    var id = battle.enlist(new BattleBots.Recruit(side.key(), false, 0.5)).id();
    battle.spawn(id, new Spot(STREET.x(), STREET.y(), STREET.z() + away));
    return id;
  }

  private Sighting see(UUID id) {
    return battle.sightings().stream()
        .filter(seen -> seen.id().equals(id))
        .findFirst()
        .orElseThrow();
  }

  private void tick(int ticks) {
    for (var n = 0; n < ticks; n++) battle.tick();
  }

  private Map<Tile, Headcount> standing() {
    var standing = new HashMap<>(Map.of(HERE, new Headcount(0, 1)));
    guest.stand(standing);
    return standing;
  }

  @Test
  void enemiesSeeItAndKillItAndThenItCountsForNothing() {
    guest.spawn(STREET, SimBattle.Arms.NOTHING);
    var enemy = stand(Side.DEFENDERS, -4);
    battle.arm(enemy, Armory.arms(Gear.IRON), 0);
    assertThat(standing()).containsEntry(HERE, new Headcount(1, 1));
    tick(20 * 20);
    assertThat(see(Guest.ID).alive()).isFalse();
    assertThat(standing()).containsEntry(HERE, new Headcount(0, 1));
  }

  @Test
  void aBlastHurtsItAsItHurtsAnybody() {
    guest.spawn(STREET, SimBattle.Arms.NOTHING);
    var bot = stand(Side.ATTACKERS, 0);
    battle.blast(see(bot).stance().pos().plus(0, 0.5, 3), 3, Optional.empty());
    assertThat(see(Guest.ID).condition().health())
        .isLessThan(20)
        .isEqualTo(see(bot).condition().health());
  }

  @Test
  void itStrikesWhoeverItLooksAt() {
    guest.spawn(STREET, Armory.arms(Gear.IRON));
    var enemy = stand(Side.DEFENDERS, 2);
    battle
        .players()
        .tell(Guest.ID, List.of(new BodyCommand.Look(0, 0), battle.players().strike(enemy)));
    tick(1);
    assertThat(see(enemy).condition().health()).isLessThan(20);
  }

  @Test
  void itsOwnSideSeesItAndGoesAlong() {
    guest.spawn(STREET, SimBattle.Arms.NOTHING);
    var friend = stand(Side.ATTACKERS, 14);
    var ground = new Order.Ground(new Cell(HERE.x(), HERE.z()), STREET);
    battle.orders(
        Side.ATTACKERS.key(),
        List.of(
            new Order(
                ground, Order.Troops.behind(Guest.ID, List.of(friend)), false, Optional.empty())));
    tick(20 * 8);
    assertThat(see(friend).stance().pos().distance(see(Guest.ID).stance().pos())).isLessThan(6);
  }
}
