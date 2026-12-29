package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import java.util.Locale;
import java.util.function.BiConsumer;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;

enum MenuStyle {
  ILLUSTRATED,
  PLAIN,
  INVENTORY;

  private static final String SETTING = "settings.interface";

  String id() {
    return name().toLowerCase(Locale.ROOT);
  }

  static MenuStyle read(Player player, NamespacedKey key) {
    var value =
        player
            .getPersistentDataContainer()
            .getOrDefault(key, PersistentDataType.STRING, ILLUSTRATED.id());
    return valueOf(value.toUpperCase(Locale.ROOT));
  }

  static void bind(ModuleContext context, NamespacedKey key, BiConsumer<Player, MenuStyle> save) {
    var settings = context.services().require(SettingsRegistry.class);
    var server = context.plugin().getServer();
    settings.requireDefault(SETTING, SettingValue.choice(ILLUSTRATED.id()));
    settings.bind(
        SETTING,
        SettingBinding.of(
            uuid -> {
              var player = server.getPlayer(uuid);
              return player == null
                  ? SettingBinding.unavailable(SettingsCopy.stormOffline())
                  : SettingBinding.available(SettingValue.choice(read(player, key).id()));
            },
            (uuid, value) -> {
              var player = server.getPlayer(uuid);
              if (player == null) {
                return SettingBinding.refused(SettingsCopy.stormOffline());
              }
              save.accept(player, valueOf(SettingBinding.choice(value).toUpperCase(Locale.ROOT)));
              return SettingBinding.saved(value);
            }));
  }

  void save(Player player, NamespacedKey key) {
    player.getPersistentDataContainer().set(key, PersistentDataType.STRING, id());
  }
}
