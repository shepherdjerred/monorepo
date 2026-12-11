package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.qol.domain.QolCopy;
import java.util.Optional;
import org.bukkit.Server;
import org.bukkit.entity.Player;

/** The Travel Compass storage choice, using the same state as dropping and retrieving the item. */
final class CompassSettings {

  private CompassSettings() {}

  static void bind(SettingsRegistry registry, Server server, StarterCompass compass) {
    registry.bind(
        "qol.travel_compass",
        SettingBinding.of(
            id -> {
              var player = server.getPlayer(id);
              if (player == null) {
                return SettingBinding.unavailable(QolCopy.settingsCompassOnline());
              }
              return unavailable(player, compass)
                  .map(SettingBinding::unavailable)
                  .orElseGet(
                      () -> SettingBinding.available(SettingValue.of(!compass.stowed(player))));
            },
            (id, value) -> {
              var player = server.getPlayer(id);
              if (player == null) {
                return SettingBinding.refused(QolCopy.settingsCompassOnline());
              }
              var refused = unavailable(player, compass);
              if (refused.isPresent()) {
                return SettingBinding.refused(refused.orElseThrow());
              }
              return compass
                  .setStowed(player, !SettingBinding.on(value))
                  .thenApply(saved -> Result.ok(value));
            }));
  }

  private static Optional<String> unavailable(Player player, StarterCompass compass) {
    if (!compass.loaded(player)) {
      return Optional.of(QolCopy.settingsCompassLoading());
    }
    if (!compass.manages(player)) {
      return Optional.of(QolCopy.settingsCompassWorld());
    }
    if (!compass.pending(player)) {
      return Optional.of(QolCopy.settingsCompassEmpty());
    }
    return Optional.empty();
  }
}
