package com.shepherdjerred.thestorm.titles.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.titles.app.TitleStore;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;

/** Installs the Titles runtime, Chest GUI listener, and {@code /title} commands. */
public final class TitlesPaper {

  private TitlesPaper() {}

  public static TitleRuntime install(ModuleContext context, TitleStore store) {
    var runtime = new TitleRuntime(context, store);
    var menu = new TitleMenu(runtime);
    var menuListener = new TitleMenuListener(menu);
    var commands = new TitleCommands(runtime, menu);

    runtime.install();
    context.plugin().getServer().getPluginManager().registerEvents(menuListener, context.plugin());
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> commands.register(context.commands(event.registrar())));
    return runtime;
  }
}
