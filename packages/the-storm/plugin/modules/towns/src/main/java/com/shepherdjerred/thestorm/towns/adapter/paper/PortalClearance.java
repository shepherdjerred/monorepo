package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPlan;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import java.util.HashSet;
import java.util.List;
import java.util.function.Function;
import org.bukkit.Axis;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.data.Orientable;

/**
 * Reject the selection if any affected chunk or its immediate perimeter contains a portal. Loaded
 * chunks only. Never trigger synchronous chunk I/O to review an outpost.
 */
record PortalClearance(java.util.function.Predicate<ChunkPos> reserved)
    implements org.bukkit.event.Listener {
  /** Keep the checked perimeter clear while a purchase or expansion is being persisted. */
  @org.bukkit.event.EventHandler(
      priority = org.bukkit.event.EventPriority.LOWEST,
      ignoreCancelled = true)
  void onCreate(org.bukkit.event.world.PortalCreateEvent event) {
    for (var block : event.getBlocks()) {
      var chunk = ChunkPos.ofBlock(block.getWorld().getName(), block.getX(), block.getZ());
      if (reserved.test(chunk)) {
        event.setCancelled(true);
        return;
      }
    }
  }

  enum Status {
    CLEAR,
    UNLOADED,
    PORTAL
  }

  static Status inspect(World world, ClaimPlan plan) {
    var portal = (Orientable) Material.NETHER_PORTAL.createBlockData();
    return inspect(plan.additions(), location -> inspect(world, location, portal));
  }

  static Status inspect(List<Claim> additions, Function<ChunkPos, Status> inspect) {
    var inspected = new HashSet<ChunkPos>();
    for (var claim : additions) {
      for (var location : claim.chunk().square(1)) {
        if (!inspected.add(location)) continue;
        var result = inspect.apply(location);
        if (result != Status.CLEAR) return result;
      }
    }
    return Status.CLEAR;
  }

  private static Status inspect(World world, ChunkPos location, Orientable portal) {
    if (!world.isChunkLoaded(location.x(), location.z())) return Status.UNLOADED;
    var chunk = world.getChunkAt(location.x(), location.z());
    for (Axis axis : portal.getAxes()) {
      portal.setAxis(axis);
      if (chunk.contains(portal)) return Status.PORTAL;
    }
    return Status.CLEAR;
  }
}
