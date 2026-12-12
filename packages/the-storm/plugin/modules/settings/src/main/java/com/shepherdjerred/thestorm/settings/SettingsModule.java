package com.shepherdjerred.thestorm.settings;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.settings.adapter.paper.SettingsPaper;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;

/**
 * One place to see and change every player preference: {@code /settings} and its chest menu over
 * the shared {@link com.shepherdjerred.thestorm.core.settings.SettingsRegistry}. Each module keeps
 * its own storage and binds its keys; this module holds no state of its own.
 */
public final class SettingsModule implements StormModule {

  @Override
  public String id() {
    return "settings";
  }

  @Override
  public void enable(ModuleContext context) {
    context.services().require(PlayerResetRegistry.class).stateless(id());
    var command = SettingsPaper.command(context);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> command.register(context.commands(event.registrar())));
  }
}
