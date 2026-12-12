package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.essentials.app.TpaToggles;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;

/**
 * Binds {@code essentials.teleport_requests} to the same {@link TpaToggles} as {@code /tptoggle}.
 */
final class TeleportRequestSettings {

  private TeleportRequestSettings() {}

  static void bind(SettingsRegistry registry, TpaToggles toggles) {
    registry.bind(
        "essentials.teleport_requests",
        SettingBinding.of(
            player ->
                toggles.loaded()
                    ? SettingBinding.available(SettingValue.of(toggles.accepting(player)))
                    : SettingBinding.unavailable(EssentialsCopy.settingsTeleportRequestsLoading()),
            (player, value) ->
                toggles.loaded()
                    ? toggles
                        .set(player, SettingBinding.on(value))
                        .thenApply(accepting -> Result.ok(SettingValue.of(accepting)))
                    : SettingBinding.refused(EssentialsCopy.settingsTeleportRequestsLoading())));
  }
}
