package com.shepherdjerred.thestorm.settings;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.settings.adapter.http.AccountEndpoint;
import com.shepherdjerred.thestorm.settings.adapter.paper.SettingsPaper;
import com.shepherdjerred.thestorm.settings.adapter.paper.WebSettings;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.Optional;

/**
 * One place to see and change every player preference: {@code /settings} and its chest menu over
 * the shared {@link com.shepherdjerred.thestorm.core.settings.SettingsRegistry}. Each module keeps
 * its own storage and binds its keys; this module holds no state of its own.
 */
public final class SettingsModule implements StormModule {

  private Optional<WebSettings> web = Optional.empty();

  @Override
  public String id() {
    return "settings";
  }

  @Override
  public void enable(ModuleContext context) {
    context.services().require(PlayerResetRegistry.class).stateless(id());
    var config = context.loadConfig("settings-web.yml", AccountEndpoint.Config.class);
    web =
        AccountEndpoint.read(config, name -> Optional.ofNullable(System.getenv(name)))
            .map(endpoint -> new WebSettings(context, endpoint));
    var command = SettingsPaper.command(context, web);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> command.register(context.commands(event.registrar())));
  }

  @Override
  public void disable() {
    web.ifPresent(WebSettings::close);
    web = Optional.empty();
  }
}
