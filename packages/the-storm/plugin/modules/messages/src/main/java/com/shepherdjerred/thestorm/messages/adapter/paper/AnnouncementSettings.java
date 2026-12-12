package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.messages.domain.Channel;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import java.util.Locale;
import java.util.Set;
import org.bukkit.Server;

/**
 * Binds announcement settings to the same {@link PreferenceStore} as {@code /toggle-tips}, {@code
 * /toggle-ads} and {@code /toggle-games}. The choice lives in the player's own data, so it can only
 * change while they are online.
 */
public final class AnnouncementSettings {

  private AnnouncementSettings() {}

  /** Registers one key per channel; a channel the server does not announce is unavailable. */
  public static void bind(
      SettingsRegistry registry, Server server, PreferenceStore store, Set<Channel> announced) {
    for (var channel : Channel.values()) {
      var label = ToggleCommands.label(channel);
      registry.bind(
          "messages." + channel.name().toLowerCase(Locale.ROOT),
          SettingBinding.of(
              player -> {
                var online = server.getPlayer(player);
                if (!announced.contains(channel)) {
                  return SettingBinding.unavailable(
                      MessagesCopy.settingsAnnouncementInactive(label));
                }
                if (online == null) {
                  return SettingBinding.unavailable(MessagesCopy.settingsAnnouncementOnline(label));
                }
                return SettingBinding.available(SettingValue.of(store.read(online).hears(channel)));
              },
              (player, value) -> {
                if (!announced.contains(channel)) {
                  return SettingBinding.refused(MessagesCopy.settingsAnnouncementInactive(label));
                }
                var online = server.getPlayer(player);
                if (online == null) {
                  return SettingBinding.refused(MessagesCopy.settingsAnnouncementOnline(label));
                }
                var hears = store.set(online, channel, SettingBinding.on(value)).hears(channel);
                return SettingBinding.saved(SettingValue.of(hears));
              }));
    }
  }
}
