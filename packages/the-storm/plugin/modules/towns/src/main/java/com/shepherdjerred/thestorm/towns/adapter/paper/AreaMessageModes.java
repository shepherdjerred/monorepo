package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.area.AreaMessageMode;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;

/**
 * Each player's {@link AreaMessageMode}, kept in their persistent data container under {@code
 * thestorm:area_messages} so it survives restarts without a database. A player who never chose has
 * no value and gets the default; a stored value that is not a mode fails loudly.
 */
final class AreaMessageModes {

  private final NamespacedKey key;

  AreaMessageModes(NamespacedKey key) {
    this.key = key;
  }

  AreaMessageMode read(Player player) {
    var stored = player.getPersistentDataContainer().get(key, PersistentDataType.STRING);
    return stored == null ? AreaMessageMode.DEFAULT : AreaMessageMode.parse(stored);
  }

  void write(Player player, AreaMessageMode mode) {
    player.getPersistentDataContainer().set(key, PersistentDataType.STRING, mode.id());
  }
}
