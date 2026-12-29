package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import com.shepherdjerred.thestorm.towns.domain.lock.LockSharing;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.town.TownAlliance;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Material;
import org.bukkit.block.Block;

final class LockPlacement {
  private LockPlacement() {}

  /** A legacy pass or alliance may still cover switches. Test live permissions on every pulse. */
  static Optional<LockAccess.RedstoneRefusal> controlsRefusal(
      TownsState towns, Lock lock, Claim claim) {
    var id = claim.townId();
    var town = towns.town(id);
    if (town.isEmpty()) return Optional.of(LockAccess.RedstoneRefusal.WILDERNESS);
    // The machine itself can be on a personal claim next to a different control claim.
    var effective =
        lock.options().sharedWithTown() && personal(towns, lock)
            ? lock.withOptions(lock.options().withShared(false))
            : lock;
    var refusal = LockAccess.controlsRefusal(effective, claim, town.get());
    if (refusal.isPresent() || claim.resident().isPresent()) return refusal;
    var controls = new Act(Action.USE_REDSTONE, Subject.REDSTONE_COMPONENT);
    if (towns.guests().alliancesOf(id).stream()
            .anyMatch(a -> a.status() == TownAlliance.Status.ACTIVE)
        || towns.guests().guestPassesOf(id).stream()
            .anyMatch(pass -> towns.access(pass.guest(), claim, controls).gate().isEmpty())) {
      return Optional.of(LockAccess.RedstoneRefusal.CLAIM_ACCESS_WIDER);
    }
    return Optional.empty();
  }

  static LockSharing.Shape shape(Material type) {
    return type == Material.CHEST || type == Material.TRAPPED_CHEST
        ? LockSharing.Shape.CHEST
        : LockSharing.Shape.OTHER;
  }

  static LockSharing sharing(TownsState towns, BlockKinds kinds, UUID owner, Block block) {
    var town = towns.townIdOf(owner);
    var move = false;
    var land = towns.landAt(block.getWorld().getName(), block.getX(), block.getY(), block.getZ());
    // A future return of a personal claim to shared use must not activate a default town grant.
    if (land instanceof Land.TownLand(var home) && home.resident().isPresent()) {
      return LockSharing.DEFAULT.at(shape(block.getType()));
    }
    if (town.isPresent()
        && land instanceof Land.TownLand(var claim)
        && claim.townId().equals(town.get())) {
      var policy = towns.land().charter(town.get());
      move =
          switch (kinds.lockKind(block.getType())) {
            case DOOR -> policy.sharedDoors();
            case CONTAINER -> kinds.isLockable(block.getType()) && policy.sharedStorage();
            case ENTITY -> false;
          };
    }
    return LockSharing.DEFAULT.town(town, move).at(shape(block.getType()));
  }

  /**
   * The town {@code lock} is shared with: its owner's, while the owner shares it and none of its
   * blocks stands on a personal chunk, where a town share opens nothing to other members.
   */
  static Optional<UUID> sharedTown(TownsState towns, Lock lock) {
    if (!lock.options().sharedWithTown() || personal(towns, lock)) {
      return Optional.empty();
    }
    return towns.townIdOf(lock.owner()).filter(lock::sharedWith);
  }

  static boolean personal(TownsState towns, Lock lock) {
    for (var block : lock.blocks()) {
      if (towns.landAt(block.world(), block.x(), block.y(), block.z())
              instanceof Land.TownLand(var claim)
          && claim.resident().isPresent()) {
        return true;
      }
    }
    return false;
  }
}
