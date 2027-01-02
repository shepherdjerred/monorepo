package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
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

  private static final String SETTING = "towns.area_messages";
  private final NamespacedKey key;

  AreaMessageModes(NamespacedKey key) {
    this.key = key;
  }

  AreaMessageMode read(Player player) {
    return read(player, AreaMessageMode.DEFAULT);
  }

  AreaMessageMode read(Player player, AreaMessageMode defaultMode) {
    var stored = player.getPersistentDataContainer().get(key, PersistentDataType.STRING);
    return stored == null ? defaultMode : AreaMessageMode.parse(stored);
  }

  void write(Player player, AreaMessageMode mode) {
    player.getPersistentDataContainer().set(key, PersistentDataType.STRING, mode.id());
  }

  void bind(ModuleContext context) {
    var server = context.plugin().getServer();
    var registry = context.services().require(SettingsRegistry.class);
    registry.requireDefault(SETTING, SettingValue.choice(AreaMessageMode.DEFAULT.id()));
    registry.bind(
        SETTING,
        SettingBinding.of(
            id -> {
              var player = server.getPlayer(id);
              return player == null
                  ? SettingBinding.unavailable(TownsCopy.areaMessagesOnline())
                  : SettingBinding.available(SettingValue.choice(read(player).id()));
            },
            (id, value) -> {
              var player = server.getPlayer(id);
              if (player == null) {
                return SettingBinding.refused(TownsCopy.areaMessagesOnline());
              }
              var mode = AreaMessageMode.parse(SettingBinding.choice(value));
              write(player, mode);
              return SettingBinding.saved(value);
            }));
  }
}
