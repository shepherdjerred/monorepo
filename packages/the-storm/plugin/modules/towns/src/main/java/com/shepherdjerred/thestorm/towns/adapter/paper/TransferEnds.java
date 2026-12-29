package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.block.Block;
import org.bukkit.entity.Entity;
import org.bukkit.inventory.Inventory;

/**
 * Resolves Paper inventories into {@link LockAccess.TransferEnd} values for the lock transfer
 * rules: locked ends with their sharing and own-claim town context, unlocked placed ends with their
 * placer's town, and pre-existing unplaced non-lockable containers on non-public-build claims.
 */
final class TransferEnds {

  private TransferEnds() {}

  /**
   * Every end of an item move out of {@code source} into {@code destination}. An inventory held by
   * an entity (a hopper or chest minecart) is unlocked, placed by whoever put it down by hand. One
   * with no place in the world (a plugin's menu) has no ends.
   */
  static List<LockAccess.TransferEnd> of(LockGuard locks, Inventory source, Inventory destination) {
    var ends = new ArrayList<LockAccess.TransferEnd>(4);
    addEnds(locks, source, ends);
    addEnds(locks, destination, ends);
    return ends;
  }

  private static void addEnds(
      LockGuard locks, Inventory inventory, List<LockAccess.TransferEnd> ends) {
    if (inventory.getHolder(false) instanceof Entity cart) {
      var placer = locks.placers().placedBy(cart);
      ends.add(
          placer == null
              ? LockAccess.TransferEnd.unplaced()
              : LockAccess.TransferEnd.placedBy(placer, locks.towns().townIdOf(placer)));
      return;
    }
    for (var location : Chests.locations(inventory)) {
      ends.add(endAt(locks, location));
    }
  }

  private static LockAccess.TransferEnd endAt(LockGuard locks, Location location) {
    var block = Guard.world(location).getBlockAt(location);
    var lock = locks.lockOf(block);
    if (lock != null) {
      return LockAccess.TransferEnd.locked(
          lock.owner(), locks.sharedTown(lock), ownClaimTown(locks, lock, block));
    }
    var placer = locks.placers().placedBy(block);
    if (placer != null) {
      return LockAccess.TransferEnd.placedBy(placer, locks.towns().townIdOf(placer));
    }
    if (locks.kinds().isNonLockableTransferContainer(block.getType())
        && locks.landAt(block) instanceof Land.TownLand(var claim)
        && !claim.flags().has(ClaimFlag.PUBLIC_BUILD)) {
      return LockAccess.TransferEnd.unplacedNonLockable(claim.townId(), claim.resident());
    }
    return LockAccess.TransferEnd.unplaced();
  }

  /**
   * The town or camp claim {@code block} stands on when {@code lock}'s owner belongs to that town
   * or camp and holds the chunk (shared or their own personal chunk).
   */
  private static Optional<UUID> ownClaimTown(LockGuard locks, Lock lock, Block block) {
    if (!(locks.landAt(block) instanceof Land.TownLand(var claim))) {
      return Optional.empty();
    }
    if (!Optional.of(claim.townId()).equals(locks.towns().townIdOf(lock.owner()))) {
      return Optional.empty();
    }
    if (claim.resident().filter(resident -> !resident.equals(lock.owner())).isPresent()) {
      return Optional.empty();
    }
    return Optional.of(claim.townId());
  }
}
