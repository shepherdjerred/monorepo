package com.shepherdjerred.thestorm.core.world;

import org.bukkit.Location;

/** Whether a location is inside Spawn Town, the server's starting town. */
public interface SpawnTown {

  /** Whether {@code location} is inside Spawn Town, at any height. */
  boolean contains(Location location);
}
