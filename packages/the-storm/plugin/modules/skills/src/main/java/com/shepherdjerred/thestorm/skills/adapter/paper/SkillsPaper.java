package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.skills.app.SkillLevelUp;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.skills.app.SkillLoadoutStore;
import com.shepherdjerred.thestorm.skills.app.SkillPreferencesStore;
import com.shepherdjerred.thestorm.skills.domain.SkillsConfig;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.function.Consumer;

/** Installs the skill runtime, active ability manager, split event listeners, and commands. */
public final class SkillsPaper {
  private SkillsPaper() {}

  /**
   * Registers the skill runtime, active ability manager, all twenty-skill listeners, and commands.
   *
   * @param levelUps told of every saved level up, on the main thread
   */
  public static void install(
      ModuleContext context,
      SkillLevels levels,
      SkillsConfig config,
      Consumer<SkillLevelUp> levelUps) {
    installListeners(context, levels, config, levelUps);
    var commands = new SkillsCommands(context, levels, config);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS, event -> commands.register(event.registrar()));
  }

  /** Registers the skill runtime, active ability manager, and all twenty-skill listeners. */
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
    context.services().provide(SkillRuntime.class, runtime);
    context.services().provide(AbilityManager.class, abilities);

    var pluginManager = context.plugin().getServer().getPluginManager();
    var plugin = context.plugin();
    pluginManager.registerEvents(runtime, plugin);
    pluginManager.registerEvents(abilities, plugin);
    pluginManager.registerEvents(new BlockProvenanceListener(runtime), plugin);
    pluginManager.registerEvents(new GatheringListener(runtime, abilities), plugin);
    pluginManager.registerEvents(new CombatListener(runtime, abilities), plugin);
    pluginManager.registerEvents(new CraftUtilityListener(runtime, abilities), plugin);
    pluginManager.registerEvents(new AdventureArcaneListener(runtime, abilities), plugin);
    return runtime;
  }
}
