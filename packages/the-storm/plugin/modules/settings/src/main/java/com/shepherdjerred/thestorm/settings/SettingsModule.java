package com.shepherdjerred.thestorm.settings;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.settings.adapter.http.AccountEndpoint;
import com.shepherdjerred.thestorm.settings.adapter.paper.AccessCommands;
import com.shepherdjerred.thestorm.settings.adapter.paper.RecapCommands;
import com.shepherdjerred.thestorm.settings.adapter.paper.SettingsPaper;
import com.shepherdjerred.thestorm.settings.adapter.paper.StormMenu;
import com.shepherdjerred.thestorm.settings.adapter.paper.StormMenuCommand;
import com.shepherdjerred.thestorm.settings.adapter.paper.WebSettings;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.Optional;

/**
 * One place to see and change every player preference: {@code /settings} and its chest menu over
 * the shared {@link com.shepherdjerred.thestorm.core.settings.SettingsRegistry}. Each module keeps
 * its own storage and binds its keys. The shared menu style lives on the vanilla player record.
 */
public final class SettingsModule implements StormModule {

  private Optional<WebSettings> web = Optional.empty();
  private Optional<StormMenu> screen = Optional.empty();

  @Override
  public String id() {
    return "settings";
  }

  @Override
  public void enable(ModuleContext context) {
    context.database().migrate(id(), SettingsModule.class.getClassLoader());
    var recap = new RecapCommands(context);
    var support = new AccessCommands(context);
    var config = context.loadConfig("settings-web.yml", AccountEndpoint.Config.class);
    web =
        AccountEndpoint.read(config, name -> Optional.ofNullable(System.getenv(name)))
            .map(endpoint -> new WebSettings(context, endpoint));
    var command = SettingsPaper.command(context, web);
    var menu = new StormMenu(context);
    screen = Optional.of(menu);
    var menuCommand = new StormMenuCommand(menu);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> {
              var registrar = context.commands(event.registrar());
              command.register(registrar);
              menuCommand.register(registrar);
              recap.register(registrar);
              support.register(registrar);
            });
  }

  @Override
  public void disable() {
    screen.ifPresent(StormMenu::close);
    screen = Optional.empty();
    web.ifPresent(WebSettings::close);
    web = Optional.empty();
  }
}
