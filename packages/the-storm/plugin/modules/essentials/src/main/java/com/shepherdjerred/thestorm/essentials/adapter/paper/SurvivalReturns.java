package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.snapshot.ReturnLanding;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.essentials.app.RuntimeDestinations;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.entity.Player;

final class SurvivalReturns implements ReturnLanding {
  private final Protection protection;
  private final SealedWorlds sealed;
  private final RuntimeDestinations destinations;
  private final java.util.Set<java.util.UUID> preparing = new java.util.HashSet<>();

  SurvivalReturns(Protection protection, SealedWorlds sealed, RuntimeDestinations destinations) {
    this.protection = protection;
    this.sealed = sealed;
    this.destinations = destinations;
  }

  @Override
  public boolean preparing(java.util.UUID id) {
    return preparing.contains(id);
  }

  @Override
  public Optional<Location> resolve(Player player, Optional<Location> original) {
    preparing.remove(player.getUniqueId());
    if (original.isPresent()) {
      var at = original.orElseThrow();
      // A cold chunk is not an unsafe origin. The session stays frozen and retries.
      if (!sealed.isSealed(at) && !loaded(player, at)) return Optional.empty();
      var nearby = safe(player, at);
      if (nearby.isPresent()) return nearby;
    }
    return Positions.toLocation(player.getServer(), destinations.spawn())
        .filter(at -> loaded(player, at))
        .flatMap(at -> safe(player, at));
  }

  private boolean loaded(Player player, Location at) {
    if (SafeLocations.isLoaded(at)) return true;
    preparing.add(player.getUniqueId());
    var _ = at.getWorld().getChunkAtAsync(at);
    return false;
  }

  private Optional<Location> safe(Player player, Location at) {
    if (sealed.isSealed(at)) return Optional.empty();
    java.util.function.Predicate<Location> permitted =
        spot ->
            spot.getWorld().getWorldBorder().isInside(spot)
                && protection
                    .check(player.getUniqueId(), ProtectedAction.TELEPORT_INTO, spot)
                    .isAllowed();
    if (SafeLocations.isSafe(at) && permitted.test(at)) return Optional.of(at);
    return SafeLocations.nearestSafe(at, permitted);
  }
}
