package com.shepherdjerred.thestorm.shops.app;

import java.util.Set;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/**
 * The NPC shops. The npcs module calls {@link #open(Player, String, Location)} when a player talks
 * to a shopkeeper; its content should name catalogs that {@link #has} accepts. The player must stay
 * within {@code catalogs.maxDistance} blocks of the shopkeeper for every button in the shop. A
 * catalog with {@code availability: season:<event>} opens only while core's {@code ActiveSeasons}
 * says that event is running; otherwise {@code open} tells the player when it opens instead of
 * showing the menu, and its trades are refused. Main thread only.
 */
public interface ServerShops {

  /**
   * Shows {@code player} the catalog's menu, tied to where the shopkeeper stands.
   *
   * @throws IllegalArgumentException if no catalog has {@code catalogId}
   */
  void open(Player player, String catalogId, Location shopkeeper);

  /**
   * Shows {@code player} the catalog's menu, tied to where the player stands.
   *
   * @throws IllegalArgumentException if no catalog has {@code catalogId}
   */
  void open(Player player, String catalogId);

  /** Whether a catalog with this id is loaded. */
  boolean has(String catalogId);

  /** Every loaded catalog id. */
  Set<String> catalogIds();

  /** Seasonal catalogs whose event is running and can be opened with the player command. */
  Set<String> openSeasonalCatalogIds();
}
