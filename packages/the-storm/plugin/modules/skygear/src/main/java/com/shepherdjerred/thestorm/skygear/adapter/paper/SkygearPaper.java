package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.core.flight.FlightChecks;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.protection.SettledLand;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import com.shepherdjerred.thestorm.core.world.AuditedBlockChanges;
import com.shepherdjerred.thestorm.core.world.BlockChanges;
import com.shepherdjerred.thestorm.core.world.HeldBlockGuard;
import com.shepherdjerred.thestorm.core.world.HeldBlockReplaceGuard;
import com.shepherdjerred.thestorm.core.world.PlacedBlocks;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.npcs.app.NpcActions;
import com.shepherdjerred.thestorm.qol.app.CombatStatus;
import com.shepherdjerred.thestorm.skygear.app.SkyMaterials;
import com.shepherdjerred.thestorm.skygear.app.SkygearStore;
import com.shepherdjerred.thestorm.skygear.domain.GearConfig;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Location;
import org.bukkit.event.Listener;

/** Puts the movement items on the server. */
public final class SkygearPaper {

  /** The dialogue action that opens the trades; the Skywright's NPC content names it. */
  public static final String TRADE_ACTION = "skygear.trade";

  private static final Duration TICK = Duration.ofMillis(50);
  private static final Duration DELIVERY = Duration.ofSeconds(5);

  private final ModuleContext context;
  private final Hooks hooks;

  private SkygearPaper(ModuleContext context, Hooks hooks) {
    this.context = context;
    this.hooks = hooks;
  }

  /** Registers everything; the store is read in the background. */
  public static SkygearPaper install(ModuleContext context, GearConfig config, SkygearStore store) {
    var services = context.services();
    var server = context.plugin().getServer();
    var items = new GearItems(config, context.random());
    services.provide(SkyMaterials.class, items);
    var runtime =
        new GearRuntime(
            new GearRuntime.Host(server, context.scheduler(), context.time(), context.logger()),
            land(context, config),
            config,
            context.hud().actionBars());
    var changes = services.require(BlockChanges.class);
    var blocks = new BuildBlocks(runtime, changes);
    var builds = new Builds(runtime, items, store, blocks);
    var travellers = new Travellers(runtime, store);
    var buildUse =
        new BuildUse(
            runtime,
            builds,
            blocks,
            new BuildUse.Neighbours(services.find(SettledLand.class), PlayerNames.from(context)));
    var hooks = new Hooks(runtime, services.require(CombatStatus.class), FlightChecks.on(server));
    var updrafts = new Updrafts(runtime, blocks.book());
    var glass =
        new SkyglassListener(
            runtime,
            items,
            new PlacedBlocks(GearRuntime.key("placed_skyglass")),
            new SkyglassListener.Odds(services.require(MobLevels.class), context.random()));
    if (changes instanceof AuditedBlockChanges audited) {
      audited.watch(glass::onMechanism);
    }
    var desk = new TradeDesk(runtime, items, travellers, services.require(Menus.class));
    var skywright =
        new Skywright(services.require(WorldEntry.class), config.skylands().world(), desk);
    services
        .require(NpcActions.class)
        .register(TRADE_ACTION, (player, _) -> skywright.trade(player));
    // A break of a bridge is answered before the guard refuses every other change to it.
    listen(
        context,
        List.of(
            buildUse,
            new HeldBlockGuard(block -> builds.holding(block).isPresent()),
            new HeldBlockReplaceGuard(block -> builds.holding(block).isPresent()),
            new ItemGuard(items),
            glass,
            new FlightLimiter(runtime),
            hooks,
            new WindCharms(runtime, items, travellers),
            new UseListener(runtime, items, new UseListener.Uses(hooks, buildUse, updrafts))));
    var paper = new SkygearPaper(context, hooks);
    paper.load(store, builds, travellers);
    paper.repeat(builds, updrafts);
    services
        .require(PlayerResetRegistry.class)
        .register("skygear", player -> paper.reset(player, builds, travellers));
    var command = new SkygearCommand(items, desk);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> context.commands(event.registrar()).register(command.node()));
    return paper;
  }

  private static GearRuntime.Land land(ModuleContext context, GearConfig config) {
    var services = context.services();
    return new GearRuntime.Land(
        services.require(Protection.class),
        services.require(SealedWorlds.class),
        player ->
            services.find(ArenaSessions.class).filter(arena -> arena.contains(player)).isPresent(),
        at ->
            at.getWorld().getName().equals(config.skylands().world())
                && services
                    .find(SkylandsPlaces.class)
                    .filter(places -> protectedPlace(places, at))
                    .isPresent());
  }

  private static boolean protectedPlace(SkylandsPlaces places, Location at) {
    var corner = new SkylandsPlaces.Corner(at.getBlockX(), at.getBlockY(), at.getBlockZ());
    return places.places().stream()
        .map(SkylandsPlaces.Place::extent)
        .filter(extent -> extent.weight() != SkylandsPlaces.Weight.FIND)
        .flatMap(extent -> extent.areas().stream())
        .anyMatch(area -> area.near(corner, 0));
  }

  private static void listen(ModuleContext context, List<Listener> listeners) {
    var plugins = context.plugin().getServer().getPluginManager();
    listeners.forEach(listener -> plugins.registerEvents(listener, context.plugin()));
  }

  private void load(SkygearStore store, Builds builds, Travellers travellers) {
    var main = context.scheduler().mainThread();
    var _ =
        store
            .travellers()
            .thenAcceptAsync(travellers::load, main)
            .thenCompose(ignored -> store.deployments())
            .thenAcceptAsync(builds::load, main)
            .whenComplete((_, failure) -> {
              if (failure != null) {
                context.logger().error("Could not load Skylands item data", failure);
              }
            });
  }

  private void repeat(Builds builds, Updrafts updrafts) {
    var scheduler = context.scheduler();
    scheduler.repeatOnMainThread(TICK, TICK, hooks::tick);
    scheduler.repeatOnMainThread(TICK, TICK.multipliedBy(Updrafts.PERIOD), updrafts::tick);
    scheduler.repeatOnMainThread(DELIVERY, DELIVERY, builds::deliver);
  }

  private CompletableFuture<Void> reset(UUID player, Builds builds, Travellers travellers) {
    return builds.reset(player).thenCompose(ignored -> travellers.reset(player));
  }

  /** Lets everyone off their rope and gives the anti-cheat its checks back. */
  public void stop() {
    hooks.stop();
  }
}
