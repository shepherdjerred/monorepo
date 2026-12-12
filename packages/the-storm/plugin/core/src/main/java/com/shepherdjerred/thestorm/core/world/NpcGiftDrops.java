package com.shepherdjerred.thestorm.core.world;

import java.util.UUID;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Item;
import org.bukkit.persistence.PersistentDataType;

/** Marks a physical NPC gift so town protection can recognize its intended recipient. */
public final class NpcGiftDrops {

  private static final NamespacedKey GIFT = new NamespacedKey("thestorm", "npc_gift_drop");

  private NpcGiftDrops() {}

  public static void reserve(Item item, UUID recipient) {
    item.setOwner(recipient);
    item.getPersistentDataContainer().set(GIFT, PersistentDataType.BOOLEAN, true);
  }

  public static boolean isGift(Item item) {
    return item.getPersistentDataContainer().has(GIFT, PersistentDataType.BOOLEAN);
  }

  public static boolean isFor(Item item, UUID recipient) {
    return recipient.equals(item.getOwner()) && isGift(item);
  }
}
