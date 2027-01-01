package com.shepherdjerred.thestorm.mobs.app;

import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.entity.LivingEntity;

/**
 * Gives mobs that another module spawns the level of the place, as natural spawns get. Published
 * through {@code context.services()}; main thread only.
 */
public interface PlaceLevels {

  /** A level for a mob at {@code at}, whoever is near. 0 where mobs have no levels. */
  int levelAt(Location at);

  /** Makes {@code mob} as strong as its level says, on top of its own attributes. */
  void apply(LivingEntity mob, int level);

  /** The coloured level in front of a mob's name. */
  Component plate(int level);
}
