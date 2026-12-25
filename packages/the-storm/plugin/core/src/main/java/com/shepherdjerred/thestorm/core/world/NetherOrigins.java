package com.shepherdjerred.thestorm.core.world;

import java.util.Optional;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;

/**
 * The survival overworld a player's way out of the shared Nether leads to. The world module writes
 * it on each completed world change and routes portals by it; telemetry reads it to spot a portal
 * that led elsewhere. Stored on the player, so it survives restarts.
 */
public final class NetherOrigins {

  /**
   * The player data key holding the origin world name. It replaced {@code nether_origin_world},
   * which could hold a world the player never entered from, so those values are not read.
   */
  public static final NamespacedKey KEY = new NamespacedKey("thestorm", "portal_origin_world");

  private NetherOrigins() {}

  /** The saved origin world name of {@code player}. Main thread only. */
  public static Optional<String> of(Player player) {
    return Optional.ofNullable(
        player.getPersistentDataContainer().get(KEY, PersistentDataType.STRING));
  }
}
