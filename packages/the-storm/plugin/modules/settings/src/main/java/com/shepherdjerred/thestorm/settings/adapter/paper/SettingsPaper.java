package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.ui.dialog.Dialogs;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import java.time.Duration;
import java.util.Optional;
import java.util.function.Consumer;
import org.bukkit.entity.Player;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;

/** Wires the settings command and menu. */
public final class SettingsPaper {

  private static final Duration DIALOG_LIFETIME = Duration.ofMinutes(10);

  private SettingsPaper() {}

  /** Registers the permission and builds {@code /settings}. */
  public static SettingsCommand command(ModuleContext context, Optional<WebSettings> web) {
    var plugins = context.plugin().getServer().getPluginManager();
    if (plugins.getPermission(SettingsCommand.PERMISSION) == null) {
      plugins.addPermission(
          new Permission(
              SettingsCommand.PERMISSION,
              SettingsCopy.commandPermission(),
              PermissionDefault.TRUE));
    }
    var settings =
        new PlayerSettings(context.services().require(SettingsRegistry.class), context.logger());
    var menu =
        new SettingsMenu(
            settings,
            context.services().require(Menus.class),
            new Dialogs(context.plugin().getServer(), context.scheduler(), DIALOG_LIFETIME));
    var open =
        web.<Consumer<Player>>map(integration -> integration::sendLink)
            .orElse(WebSettings::unavailable);
    return new SettingsCommand(settings, menu, open);
  }
}
