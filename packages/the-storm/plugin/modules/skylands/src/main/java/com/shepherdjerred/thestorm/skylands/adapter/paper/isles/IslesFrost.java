package com.shepherdjerred.thestorm.skylands.adapter.paper.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Isles;
import com.shepherdjerred.thestorm.skylands.domain.isles.Spot;
import org.bukkit.Material;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockFormEvent;

/** Keeps the water of buildings in cold biomes from freezing. */
final class IslesFrost implements Listener {
  private final Isles isles;
  private final IslesGenerator generator;

  IslesFrost(Isles isles, IslesGenerator generator) {
    this.isles = isles;
    this.generator = generator;
  }

  @EventHandler(ignoreCancelled = true)
  public void onForm(BlockFormEvent event) {
    var block = event.getBlock();
    if (event.getNewState().getType() != Material.ICE
        || block.getWorld().getGenerator() != generator) return;
    if (isles.built(new Spot(block.getX(), block.getY(), block.getZ()))) event.setCancelled(true);
  }
}
