package com.shepherdjerred.thestorm.towns.adapter.paper;

import java.util.Optional;
import java.util.UUID;
import org.bukkit.FluidCollisionMode;
import org.bukkit.block.Block;
import org.bukkit.entity.ArmorStand;
import org.bukkit.entity.ItemFrame;
import org.bukkit.entity.Player;

/**
 * The lock a player is looking at within reach: on a container, door, item frame or armor stand.
 */
final class LookedAtLock {

  /** How far away (in blocks) the container a player looks at may be. */
  static final int REACH = 5;

  private final LockGuard locks;

  LookedAtLock(LockGuard locks) {
    this.locks = locks;
  }

  /** The id of the lock {@code player} looks at, or empty when they look at none. */
  Optional<UUID> of(Player player) {
    var lookedAt = player.getTargetEntity(REACH);
    if (lookedAt instanceof ItemFrame || lookedAt instanceof ArmorStand) {
      return idAt(lookedAt.getLocation().getBlock(), true);
    }
    var block = player.getTargetBlockExact(REACH, FluidCollisionMode.NEVER);
    return block == null ? Optional.empty() : idAt(block, false);
  }

  private Optional<UUID> idAt(Block block, boolean entity) {
    var lock = locks.lockOf(block);
    if (lock == null && entity) {
      lock = locks.keptAt(block);
    }
    return lock == null ? Optional.empty() : Optional.of(lock.id());
  }
}
