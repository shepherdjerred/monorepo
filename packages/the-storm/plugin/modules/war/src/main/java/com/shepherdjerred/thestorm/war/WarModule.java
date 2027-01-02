package com.shepherdjerred.thestorm.war;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.war.adapter.paper.ArmsListener;
import com.shepherdjerred.thestorm.war.adapter.paper.DemoWars;
import com.shepherdjerred.thestorm.war.adapter.paper.GroundListener;
import com.shepherdjerred.thestorm.war.adapter.paper.WarCommand;
import com.shepherdjerred.thestorm.war.adapter.paper.WarListener;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import org.jspecify.annotations.Nullable;

/**
 * Automaton wars. For now only the demo: a war for an archived town on a disposable server. Comes
 * after battlebots, which provides the automatons; keeps nothing about players.
 */
public final class WarModule implements StormModule {

  private @Nullable DemoWars wars;

  @Override
  public String id() {
    return "war";
  }

  @Override
  public void enable(ModuleContext context) {
    context.services().require(PlayerResetRegistry.class).stateless(id());
    var demo =
        new DemoWars(
            context,
            context.loadConfig("war.yml", WarConfig.class),
            context.services().require(BattleBots.class));
    wars = demo;
    var manager = context.plugin().getServer().getPluginManager();
    manager.registerEvents(new WarListener(demo), context.plugin());
    manager.registerEvents(new ArmsListener(demo), context.plugin());
    manager.registerEvents(new GroundListener(demo), context.plugin());
    context.scheduler().runOnMainThread(demo::prepare);
    var command = new WarCommand(demo);
    command.registerPermission(manager);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> command.register(context.commands(event.registrar())));
  }

  @Override
  public void disable() {
    var current = wars;
    if (current != null) {
      current.close();
      wars = null;
    }
  }
}
