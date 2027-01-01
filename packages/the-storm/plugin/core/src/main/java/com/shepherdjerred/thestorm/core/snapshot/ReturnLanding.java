package com.shepherdjerred.thestorm.core.snapshot;

import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;

/** Resolves a survival return without creating a new paid journey or /back entry. */
@FunctionalInterface
public interface ReturnLanding {
  Optional<Location> resolve(Player player, Optional<Location> original);

  /** Did the last resolution defer this player while a destination loads? */
  default boolean preparing(java.util.UUID player) {
    return false;
  }

  static boolean move(Player player, Snapshot snapshot, Server server) {
    var p = snapshot.position();
    var world =
        snapshot.state().isEmpty()
            ? server.getWorld(p.world())
            : server.getWorld(SurvivalState.decode(snapshot.state()).world());
    var original =
        Optional.ofNullable(world)
            .map(w -> new Location(w, p.x(), p.y(), p.z(), p.yaw(), p.pitch()));
    var policy = server.getServicesManager().load(ReturnLanding.class);
    var result =
        policy == null || snapshot.vitals().gameMode().equals("CREATIVE")
            ? original
            : policy.resolve(player, original);
    if (result.isEmpty()) return false;
    var expected = result.orElseThrow();
    if (!at(player, expected) && !player.teleport(expected.clone())) return false;
    if (!at(player, expected)) return false;
    if (!result.equals(original)) {
      player
          .getPersistentDataContainer()
          .set(
              new NamespacedKey("thestorm", "displaced_origin"),
              PersistentDataType.STRING,
              p.toString());
    }
    return true;
  }

  private static boolean at(Entity player, Location target) {
    var actual = player.getLocation();
    return player.getWorld().equals(target.getWorld())
        && actual.distanceSquared(target) < 0.000001
        && Math.abs(Math.IEEEremainder(actual.getYaw() - target.getYaw(), 360)) < 0.01
        && Math.abs(actual.getPitch() - target.getPitch()) < 0.01;
  }
}
