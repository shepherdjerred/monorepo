package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;

/** Captures the receipt read back by the skills gift delivery check. */
final class SkillSavedData implements SavedPlayerData {

  private final NamespacedKey receipt;
  private final Map<UUID, Optional<String>> files = new HashMap<>();

  SkillSavedData(Plugin plugin) {
    receipt = new NamespacedKey(plugin, "last_skill_gift");
  }

  @Override
  public boolean available() {
    return true;
  }

  @Override
  public CompletableFuture<Void> save(Player player) {
    var value = player.getPersistentDataContainer().get(receipt, PersistentDataType.STRING);
    files.put(player.getUniqueId(), Optional.ofNullable(value));
    return CompletableFuture.completedFuture(null);
  }

  @Override
  public CompletableFuture<Optional<String>> marker(UUID player, NamespacedKey key) {
    var file = files.get(player);
    if (file == null) {
      return CompletableFuture.failedFuture(new IllegalStateException("no saved file"));
    }
    return CompletableFuture.completedFuture(receipt.equals(key) ? file : Optional.empty());
  }
}
