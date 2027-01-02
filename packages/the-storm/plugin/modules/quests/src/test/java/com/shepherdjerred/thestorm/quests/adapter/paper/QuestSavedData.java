package com.shepherdjerred.thestorm.quests.adapter.paper;

import com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;

final class QuestSavedData implements SavedPlayerData {
  private static final NamespacedKey RECEIPT = new NamespacedKey("thestorm", "quest_item_receipt");
  private final java.util.Map<UUID, Optional<String>> receipts = new java.util.HashMap<>();

  @Override
  public boolean available() {
    return true;
  }

  @Override
  public CompletableFuture<Void> save(Player player) {
    var value = player.getPersistentDataContainer().get(RECEIPT, PersistentDataType.STRING);
    receipts.put(player.getUniqueId(), Optional.ofNullable(value));
    return CompletableFuture.completedFuture(null);
  }

  @Override
  public CompletableFuture<Optional<String>> marker(UUID player, NamespacedKey key) {
    if (!RECEIPT.equals(key)) throw new IllegalArgumentException("Unknown receipt " + key);
    return CompletableFuture.completedFuture(receipts.getOrDefault(player, Optional.empty()));
  }
}
