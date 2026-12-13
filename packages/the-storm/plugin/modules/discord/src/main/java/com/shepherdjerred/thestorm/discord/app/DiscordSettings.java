package com.shepherdjerred.thestorm.discord.app;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.discord.domain.DiscordCopy;

/** Binds the direct-message preferences to the player's linked Discord account. */
public final class DiscordSettings {

  private DiscordSettings() {}

  public static void bind(SettingsRegistry registry, Links links) {
    for (var category : DmCategory.values()) bind(registry, links, category);
  }

  private static void bind(SettingsRegistry registry, Links links, DmCategory category) {
    registry.bindOffline(
        category.setting(),
        SettingBinding.of(
            player ->
                links
                    .of(player)
                    .map(link -> SettingBinding.available(SettingValue.of(link.receives(category))))
                    .orElseGet(() -> SettingBinding.unavailable(DiscordCopy.settingsLinkFirst())),
            (player, value) -> {
              var on = SettingBinding.on(value);
              return links
                  .setDms(player, category, on)
                  .thenApply(linked ->
                      linked
                          ? Result.<SettingValue, String>ok(SettingValue.of(on))
                          : Result.<SettingValue, String>err(DiscordCopy.settingsLinkFirst()));
            }));
  }
}
