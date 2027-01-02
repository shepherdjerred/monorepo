package com.shepherdjerred.thestorm.core.paper;

import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;

/** Synchronous teleports that verify where Paper placed the player. */
public final class Teleports {
  private Teleports() {}

  /** Returns false when the teleport is cancelled or redirected to another block. */
  public static boolean toBlock(Player player, Location destination) {
    return player.teleport(destination.clone()) && landedAtBlock(player, destination);
  }

  private static boolean landedAtBlock(Entity entity, Location destination) {
    return entity.getLocation().getBlock().equals(destination.getBlock());
  }
}
