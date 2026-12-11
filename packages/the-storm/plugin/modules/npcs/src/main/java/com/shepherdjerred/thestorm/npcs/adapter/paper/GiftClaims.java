package com.shepherdjerred.thestorm.npcs.adapter.paper;

import org.bukkit.NamespacedKey;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;

/** Stores each NPC's latest gift claim alongside the player's saved data. */
final class GiftClaims {
  private GiftClaims() {}

  static boolean claim(PersistentDataContainer playerData, String npcId, long worldDay) {
    var key = new NamespacedKey("thestorm", "npc_gift/" + npcId);
    var previous = playerData.get(key, PersistentDataType.LONG);
    if (previous != null && previous >= worldDay) {
      return false;
    }
    playerData.set(key, PersistentDataType.LONG, worldDay);
    return true;
  }
}
