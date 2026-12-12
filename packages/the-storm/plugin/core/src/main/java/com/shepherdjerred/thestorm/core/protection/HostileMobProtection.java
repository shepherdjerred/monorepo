package com.shepherdjerred.thestorm.core.protection;

import org.bukkit.Location;

/** Decides whether hostile monsters may affect players at a location, on the main thread. */
public interface HostileMobProtection {
  boolean allowsHostileMobHarm(Location victimAt);
}
