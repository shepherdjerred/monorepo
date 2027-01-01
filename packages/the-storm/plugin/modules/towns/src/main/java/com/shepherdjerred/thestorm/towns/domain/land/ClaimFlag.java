package com.shepherdjerred.thestorm.towns.domain.land;

/**
 * A switch on one claimed chunk. Every flag starts off. Each one but {@link #PRIVATE_PICKUP} opens
 * something to outsiders when on; that one closes dropped items, which anyone may pick up while it
 * is off. There is no container flag: unlocked containers still follow claim permissions, and
 * public-build permits outsiders to open them. Locks can restrict access further.
 */
public enum ClaimFlag {
  /** Players may fight each other here. */
  PVP,
  /** Explosions (TNT, creepers, crystals, beds, anchors, wind charges) may change blocks here. */
  EXPLOSIONS,
  /** Fire may spread, burn blocks and be lit by natural causes here. */
  FIRE_SPREAD,
  /** Endermen, ravagers, withers, silverfish and door-breaking zombies may change blocks here. */
  MOB_GRIEFING,
  /** Outsiders may build, break, place entities and open containers the town guards here. */
  PUBLIC_BUILD,
  /** Outsiders may use doors, buttons, levers and redstone components here. */
  PUBLIC_SWITCHES,
  /** Visitors may teleport into this shared claim. Home placement follows its own rules. */
  PUBLIC_ARRIVALS,
  /** Visitors can trade with villagers and ride vehicles. Storage and displays stay separate. */
  PUBLIC_ENTITIES,
  /**
   * Friends of the chunk's resident, or of the town owner elsewhere, may build, break, open
   * containers and use switches here. Teleports, homes and animals stay the town's own.
   */
  FRIENDS,
  /**
   * Only members, players trusted here and (with {@link #FRIENDS} on) friends may pick up items
   * dropped here. Off, anyone may, apart from someone else's death drops and NPC gifts.
   */
  PRIVATE_PICKUP,
}
