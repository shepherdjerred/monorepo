package com.shepherdjerred.thestorm.discord.app;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.discord.domain.DiscordCopy;

/**
 * Binds {@code discord.dms} to {@link Links}, the same links {@code /discord dms} changes. It only
 * applies to a player with a linked Discord account.
 */
public final class DiscordSettings {

  private DiscordSettings() {}

  public static void bind(SettingsRegistry registry, Links links) {
    registry.bind(
        "discord.dms",
        SettingBinding.of(
            player ->
                links
                    .of(player)
                    .map(link -> SettingBinding.available(SettingValue.of(link.dms())))
                    .orElseGet(() -> SettingBinding.unavailable(DiscordCopy.settingsLinkFirst())),
            (player, value) -> {
              var on = SettingBinding.on(value);
              return links
                  .setDms(player, on)
                  .thenApply(linked ->
                      linked
                          ? Result.<SettingValue, String>ok(SettingValue.of(on))
                          : Result.<SettingValue, String>err(DiscordCopy.settingsLinkFirst()));
            }));
  }
}
