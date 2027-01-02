package com.shepherdjerred.thestorm.skygear.app;

import org.bukkit.inventory.ItemStack;

/**
 * The materials the Skywright trades for, so that landmarks, fishing and other modules can give
 * them out. Published through {@code context.services()}; main thread only.
 */
public interface SkyMaterials {

  enum Part {
    SKYGLASS,
    ROOT_CLAW,
    STORM_CORE,
    SKYSHIP_ROPE,
    BOTTLED_GUST
  }

  /** A new stack of {@code amount}, from 1 to 64. */
  ItemStack create(Part part, int amount);
}
