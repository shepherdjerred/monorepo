package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import org.bukkit.Location;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Vehicle;
import org.bukkit.event.vehicle.VehicleDamageEvent;
import org.bukkit.event.vehicle.VehicleDestroyEvent;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.LivingEntityMock;
import org.mockbukkit.mockbukkit.simulate.entity.LivingEntitySimulation;

/** Beds and respawn anchors explode with nobody to blame, and claims must still stop them. */
final class WorldlessBlastTest extends AegisServer {

  @Test
  void aBlastWithoutAWorldHurtsAPlayerOnlyWherePvpIsOn() throws InterruptedException {
    alice.teleport(new Location(world, CLAIM_X + 1, Y, Z));
    assertThat(blastHurts(alice, WILD_X)).isTrue();

    server.dispatchCommand(alice, "claim flag pvp false");
    awaitLine(alice, "pvp is now off here.");
    assertThat(blastHurts(alice, WILD_X)).isFalse();

    alice.teleport(new Location(world, WILD_X, Y, Z));
    assertThat(blastHurts(alice, WILD_X - 1)).isTrue();
  }

  @Test
  void aBlastWithoutAWorldSparesAClaimsAnimalsAndVehiclesUntilExplosionsAreOn()
      throws InterruptedException {
    var cow = world.spawnEntity(new Location(world, CLAIM_X + 1, Y, Z), EntityType.COW);
    var boat =
        (Vehicle) world.spawnEntity(new Location(world, CLAIM_X + 1, Y, Z), EntityType.OAK_BOAT);
    var wildCow = world.spawnEntity(new Location(world, WILD_X, Y, Z), EntityType.COW);
    var wildBoat =
        (Vehicle) world.spawnEntity(new Location(world, WILD_X, Y, Z), EntityType.OAK_BOAT);

    assertThat(blastHurts(cow, WILD_X)).isFalse();
    assertThat(blastHurts(cow, CLAIM_X + 2)).isFalse();
    assertThat(blastBreaks(boat, WILD_X)).isFalse();
    assertThat(blastBreaks(boat, CLAIM_X + 2)).isFalse();
    assertThat(blastHurts(wildCow, WILD_X - 1)).isTrue();
    assertThat(blastBreaks(wildBoat, WILD_X - 1)).isTrue();

    // A flag covers the chunk its setter stands in.
    alice.teleport(new Location(world, CLAIM_X + 1, Y, Z));
    server.dispatchCommand(alice, "claim flag explosions true");
    awaitLine(alice, "explosions is now on here.");
    assertThat(blastHurts(cow, CLAIM_X + 2)).isTrue();
    assertThat(blastBreaks(boat, CLAIM_X + 2)).isTrue();
  }

  /** Paper gives a bed's or respawn anchor's blast a position but no world. */
  private static DamageSource worldlessBlast(int x) {
    return DamageSource.builder(DamageType.BAD_RESPAWN_POINT)
        .withDamageLocation(new Location(null, x, Y, Z))
        .build();
  }

  private boolean blastHurts(Entity victim, int x) {
    return !new LivingEntitySimulation((LivingEntityMock) victim)
        .simulateDamage(0.1, worldlessBlast(x))
        .isCancelled();
  }

  private boolean blastBreaks(Vehicle vehicle, int x) {
    var damaged = !call(new VehicleDamageEvent(vehicle, worldlessBlast(x), null, 5)).isCancelled();
    var destroyed = !call(new VehicleDestroyEvent(vehicle, worldlessBlast(x), null)).isCancelled();
    assertThat(destroyed).isEqualTo(damaged);
    return damaged;
  }
}
