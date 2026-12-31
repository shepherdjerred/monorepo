package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.world.BlockChanges;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.mechanics.app.Gatekeeper;
import com.shepherdjerred.thestorm.mechanics.app.SignCreation;
import com.shepherdjerred.thestorm.mechanics.domain.config.MechanicsConfig;
import com.shepherdjerred.thestorm.mechanics.domain.creation.CreationRules;

/** Wires the mechanics' listeners into Paper. */
public final class MechanicsPaper {

  private MechanicsPaper() {}

  public static void install(ModuleContext context, MechanicsConfig config, Protection protection) {
    Materials.verify(config);
    var plugin = context.plugin();
    var gatekeeper = new Gatekeeper(config);
    var signs = new Signs(plugin);
    var actions = new com.shepherdjerred.thestorm.mechanics.app.MechanicActions();
    context
        .services()
        .provide(com.shepherdjerred.thestorm.mechanics.app.MechanicActions.class, actions);
    var uses = new MechanicUses(context.services().require(GameCounters.class));
    uses.count(actions, plugin.getServer());
    var kit =
        new Kit(
            config,
            gatekeeper,
            signs,
            new Guard(protection),
            context.scheduler(),
            context.services().require(SealedWorlds.class),
            context.services().require(BlockChanges.class),
            actions);
    var structures = new Structures(kit, context.time());
    var copier = new SignCopier(kit);
    var handlers =
        new SignClickListener.Handlers(
            new Elevators(kit), structures, new CookingPots(kit), new LightSwitches(kit, uses));
    var creation = new SignCreation(gatekeeper, CreationRules.standard(config));
    var events = plugin.getServer().getPluginManager();
    events.registerEvents(new SignWriteListener(creation, kit, protection, structures), plugin);
    events.registerEvents(new SignClickListener(kit, copier, handlers), plugin);
    events.registerEvents(copier, plugin);
    events.registerEvents(new HiddenSwitchListener(kit), plugin);
    events.registerEvents(new RedstoneListener(kit, structures), plugin);
    var circuits = new IntegratedCircuits(context, kit, protection);
    events.registerEvents(circuits, plugin);
    circuits.start();
    events.registerEvents(new PistonListener(kit), plugin);
    events.registerEvents(new DropListener(kit), plugin);
    events.registerEvents(new PaintingListener(kit), plugin);
  }
}
