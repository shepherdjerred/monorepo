package com.shepherdjerred.thestorm.titles.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.TabTitle;
import com.shepherdjerred.thestorm.titles.app.TitleStore;
import com.shepherdjerred.thestorm.titles.domain.TitlesConfig;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;

/** Installs the Titles runtime, Chest GUI listener, and {@code /title} commands. */
public final class TitlesPaper {

  private TitlesPaper() {}

  public static TitleRuntime install(ModuleContext context, TitleStore store, TitlesConfig config) {
    var runtime = new TitleRuntime(context, store, config.zone());
    var menu = new TitleMenu(runtime);
    var menuListener = new TitleMenuListener(menu);
    var commands = new TitleCommands(runtime, menu);

    runtime.install();
    context.services().provide(TabTitle.class, runtime::prefix);
    context.plugin().getServer().getPluginManager().registerEvents(menuListener, context.plugin());
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> commands.register(context.commands(event.registrar())));
    return runtime;
  }
}
