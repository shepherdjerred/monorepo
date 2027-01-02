package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillFx;
import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillHud;
import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillMenuListener;
import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillMenus;
import com.shepherdjerred.thestorm.skills.app.SkillLevelUp;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.skills.app.SkillLoadoutStore;
import com.shepherdjerred.thestorm.skills.app.SkillPreferencesStore;
import com.shepherdjerred.thestorm.skills.app.SkillSignals;
import com.shepherdjerred.thestorm.skills.domain.SkillsConfig;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.function.Consumer;

/** Installs the skill runtime, active ability manager, UI menus, celebrations, and commands. */
public final class SkillsPaper {
  private SkillsPaper() {}

  /**
   * Registers the skill runtime, active ability manager, UI, celebrations, all twenty-skill
   * listeners, and commands.
   *
   * @param levelUps told of every saved level up, on the main thread
   */
  public static void install(
      ModuleContext context,
      SkillLevels levels,
      SkillsConfig config,
      Consumer<SkillLevelUp> levelUps) {
    var runtime = installListeners(context, levels, config, levelUps);
    var menus = context.services().require(SkillMenus.class);
    var commands = new SkillsCommands(runtime, menus);
    SkillSettings.bind(
        context
            .services()
            .require(com.shepherdjerred.thestorm.core.settings.SettingsRegistry.class),
        runtime);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> commands.register(context.commands(event.registrar())));
  }

  /**
   * Registers the skill runtime, active ability manager, UI menus, celebrations, and all
   * twenty-skill listeners.
   */
  public static SkillRuntime installListeners(
      ModuleContext context,
      SkillLevels levels,
      SkillsConfig config,
      Consumer<SkillLevelUp> levelUps) {
    var stores =
        new SkillRuntime.Stores(
            levels,
            context.services().require(SkillLoadoutStore.class),
            context.services().require(SkillPreferencesStore.class));
    var hooks = new SkillRuntime.Hooks(context.services().require(SealedWorlds.class), levelUps);
    var runtime = new SkillRuntime(context, stores, config, hooks);
    var abilities = new AbilityManager(runtime);
    var menus = new SkillMenus(runtime, runtime.fx());
    var celebrations = new Celebrations(runtime, runtime.fx());

    context.services().provide(SkillRuntime.class, runtime);
    context.services().provide(AbilityManager.class, abilities);
    context.services().provide(SkillHud.class, runtime.hud());
    context.services().provide(SkillFx.class, runtime.fx());
    context.services().provide(SkillMenus.class, menus);
    context.services().provide(Celebrations.class, celebrations);
    context
        .services()
        .find(SkillSignals.class)
        .ifPresent(signals -> signals.subscribe(celebrations::accept));

    var pluginManager = context.plugin().getServer().getPluginManager();
    var plugin = context.plugin();
    pluginManager.registerEvents(runtime, plugin);
    pluginManager.registerEvents(abilities, plugin);
    pluginManager.registerEvents(new SkillMenuListener(menus), plugin);
    pluginManager.registerEvents(celebrations, plugin);
    pluginManager.registerEvents(new BlockProvenanceListener(runtime), plugin);
    pluginManager.registerEvents(new GatheringListener(runtime, abilities), plugin);
    pluginManager.registerEvents(new CombatListener(runtime, abilities), plugin);
    pluginManager.registerEvents(new CraftUtilityListener(runtime, abilities), plugin);
    pluginManager.registerEvents(new MachineSkillListener(runtime, abilities), plugin);
    pluginManager.registerEvents(new AdventureArcaneListener(runtime, abilities), plugin);
    return runtime;
  }
}
