package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.world.NpcGiftDrops;
import java.util.UUID;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Item;
import org.bukkit.persistence.PersistentDataType;

/**
 * Whose an item on the ground is. Most drops are anyone's where the land lets them be picked up; a
 * death drop stays the dead player's and an NPC gift stays its recipient's, wherever they lie.
 */
final class Drops {

  private final NamespacedKey deathDrop;

  /**
   * @param deathDrop marks an item that spilled from a player's death
   */
  Drops(NamespacedKey deathDrop) {
    this.deathDrop = deathDrop;
  }

  /** Marks {@code item} as spilled from {@code player}'s death. */
  void markDeath(Item item, UUID player) {
    item.setThrower(player);
    item.getPersistentDataContainer().set(deathDrop, PersistentDataType.BOOLEAN, true);
  }

  /** True for {@code player}'s own drop, death drops included, or an NPC gift kept for them. */
  static boolean ownedBy(UUID player, Item item) {
    return NpcGiftDrops.isGift(item)
        ? NpcGiftDrops.isFor(item, player)
        : player.equals(item.getThrower());
  }

  /** True for someone else's death drop, or an NPC gift kept for someone else. */
  boolean keptFrom(UUID player, Item item) {
    return kept(item) && !ownedBy(player, item);
  }

  /** True for a death drop or an NPC gift: items that are someone's, not the ground's. */
  boolean kept(Item item) {
    return NpcGiftDrops.isGift(item)
        || item.getPersistentDataContainer().has(deathDrop, PersistentDataType.BOOLEAN);
  }
}
