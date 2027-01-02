package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import com.shepherdjerred.thestorm.core.world.BlockChanges;
import com.shepherdjerred.thestorm.core.world.DuelReadiness;
import com.shepherdjerred.thestorm.core.world.HeldBlockGuard;
import com.shepherdjerred.thestorm.core.world.HeldBlockReplaceGuard;
import com.shepherdjerred.thestorm.core.world.RareFinds;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.spells.adapter.paper.spell.Spells;
import com.shepherdjerred.thestorm.spells.adapter.paper.spell.Toolbox;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import com.shepherdjerred.thestorm.spells.app.SpellStore;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellsConfig;
import com.shepherdjerred.thestorm.towns.app.TownMembership;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.time.Duration;
import java.util.EnumMap;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Consumer;
import org.bukkit.Server;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Player;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.MenuType;

/** Hooks spells into Paper: items, listeners, the ticker and {@code /spells}. */
public final class SpellsPaper {

  private static final Duration TICK = Duration.ofMillis(250);
  // Spells batch 3
  private static final Duration SERVER_TICK = Duration.ofMillis(50);

  private final SpellItems items;
  private final TemporaryBlocks blocks;
  private final SpellState state;
  private final Server server;
  private final Toolbox tools;
  private final List<Cancellable> tickers;
  // Spells batch 3
  private final Lasting lasting;

  /** Opens the native 3×3 crafting menu without requiring a placed crafting table. */
  private static boolean openWorkbench(Player caster) {
    Entity body = caster;
    var previous = caster.getOpenInventory();
    MenuType.CRAFTING
        .builder()
        .location(body.getLocation())
        .checkReachable(false)
        .build(caster)
        .open();
    var opened = caster.getOpenInventory();
    return !opened.equals(previous) && opened.getType() == InventoryType.WORKBENCH;
  }

  private SpellsPaper(Toolbox tools, SpellItems items, List<Cancellable> tickers) {
    this.tools = tools;
    this.items = items;
    this.blocks = tools.blocks();
    this.state = tools.state();
    this.server = tools.server();
    this.tickers = List.copyOf(tickers);
    this.lasting = tools.lasting();
  }

  /** Land protection and the signal published when a spell goes off. */
  public record Hooks(Protection protection, SpellCasts casts) {}

  /**
   * Validates {@code config}'s Paper names, wires everything and starts loading stored state.
   *
   * @throws IllegalStateException listing every unknown material, particle, sound, entity or model
   */
  public static SpellsPaper install(
      ModuleContext context, SpellsConfig config, SpellStore store, Hooks hooks) {
    var problems = PaperNames.problems(config);
    if (!problems.isEmpty()) {
      throw new IllegalStateException(
          "Invalid spells.yml:\n%s".formatted(String.join("\n", problems)));
    }
    var server = context.plugin().getServer();
    var async = new Async(context.scheduler(), context.logger());
    var state = new SpellState();
    var protection = hooks.protection();
    var duels = new DuelMagic(context.services());
    var guard = new Guard(protection, duels);
    var say = new Say(config.label(), context.hud().actionBars());
    var waypoints = new Waypoints(store, async);
    var targets = new Targets(immune(config));
    var harm = new Harm(guard, state, context.time(), say);
    SpellHitCounts.count(harm.hits(), context.services().require(GameCounters.class));
    var changes = context.services().require(BlockChanges.class);
    var fx = fx(config);
    var blocks =
        new TemporaryBlocks(
            store,
            new TemporaryBlocks.Dependencies(server, context.time(), async, protection, changes));
    // Spells batch 3
    var lastingParts =
        new Lasting.Parts(
            server,
            context.time(),
            targets,
            guard,
            harm,
            fx,
            state,
            context.services().require(SealedWorlds.class));
    var lasting = new Lasting(lastingParts);
    // Spells batch 4
    var allies = new Allies(context.services().find(TownMembership.class), duels);
    var summons = new Summons(lastingParts, allies);
    var flight =
        new SpellFlight(
            new SpellFlight.Parts(
                context.plugin(),
                new ServerClock(server, context.time()),
                guard,
                context.services().require(SealedWorlds.class),
                state,
                summons,
                () -> context.services().find(ArenaSessions.class),
                say));
    // Spells batch 5
    var binds = new Spellbinds(lastingParts);
    var tools =
        new Toolbox(
            targets,
            guard,
            harm,
            new Teleports(guard),
            blocks,
            state,
            waypoints,
            fx,
            say,
            server,
            context.time(),
            context.random(),
            context.services().require(SealedWorlds.class),
            changes,
            // Spells batch 2
            new SpellProjectiles(harm, targets, fx, new ServerClock(server, context.time())),
            new MobControl(targets, guard, server, context.time()),
            allies,
            new WispLights(state.wisps(), blocks, guard, new ServerClock(server, context.time())),
            // Spells batch 3
            lasting,
            // Spells batch 4
            summons,
            flight,
            // Spells batch 5
            binds,
            // Spells batch 1
            SpellsPaper::openWorkbench);
    var items = new SpellItems(context.plugin(), config);
    var focusSupport =
        new Binder.FocusSupport(
            hooks.casts(),
            context.services().require(com.shepherdjerred.thestorm.spells.app.FocusReceipts.class));
    var focusRecovery = new FocusReceiptRecovery(items, state, focusSupport, async);
    var flow =
        new CastFlow(
            Spells.create(config.spells(), tools),
            config.spells(),
            tools,
            new CastFlow.Dependencies(context.scheduler(), context.analytics(), hooks.casts()));
    var binder =
        new Binder(
            items,
            state,
            config.spells(),
            new Binder.Wiring(new Binder.Storage(store, async), focusSupport));
    context
        .services()
        .provide(
            DuelReadiness.class,
            player ->
                flow.pending(player)
                    || binder.pending(player)
                    || flight.aloft(player)
                    || lasting.modifiers().active(player)
                    || !state.buffs().active(player, context.time().instant()).isEmpty());
    var plugins = server.getPluginManager();
    plugins.registerEvents(new CastListener(items, state, flow, say), context.plugin());
    plugins.registerEvents(new DiscoveryListener(items, say, duels), context.plugin());
    plugins.registerEvents(
        new BookDrops(
            items,
            config.items().book(),
            context.services().require(RareFinds.class),
            context.random()),
        context.plugin());
    plugins.registerEvents(harm, context.plugin());
    plugins.registerEvents(
        new SpellEffectsListener(
            new SpellEffectsListener.Parts(state, context.time(), targets, guard), harm),
        context.plugin());
    plugins.registerEvents(new HeldBlockGuard(tools.blocks()::holds), context.plugin());
    plugins.registerEvents(new WorldLoadListener(tools.blocks()), context.plugin());
    plugins.registerEvents(new CraftingGuard(items), context.plugin());
    // Spells batch 2
    plugins.registerEvents(tools.projectiles(), context.plugin());
    plugins.registerEvents(tools.mobs(), context.plugin());
    plugins.registerEvents(new HeldBlockReplaceGuard(tools.blocks()::holds), context.plugin());
    plugins.registerEvents(new TrailListener(state), context.plugin());
    var menu =
        new SpellMenu(
            server, config.spells(), binder, new SpellMenu.Parts(state, context.time(), say));
    plugins.registerEvents(new SpellMenuListener(menu), context.plugin());
    var command = new SpellsCommand(config, new SpellsCommand.Parts(items, binder, menu), say);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> command.register(context.commands(event.registrar())));
    var ticker = new SpellTicker(tools);
    var repeating = context.scheduler().repeatOnMainThread(TICK, TICK, ticker::tick);
    // Spells batch 3
    plugins.registerEvents(new BuffListener(lastingParts), context.plugin());
    plugins.registerEvents(new LastingListener(lasting), context.plugin());
    var lastingTicker =
        context.scheduler().repeatOnMainThread(SERVER_TICK, SERVER_TICK, lasting::tick);
    // Spells batch 4
    plugins.registerEvents(summons, context.plugin());
    plugins.registerEvents(flight, context.plugin());
    plugins.registerEvents(new DeflectListener(lastingParts), context.plugin());
    plugins.registerEvents(new SanctuaryListener(lastingParts, summons), context.plugin());
    // Spells batch 5
    binds.listeners().forEach(listener -> plugins.registerEvents(listener, context.plugin()));
    plugins.registerEvents(new BuffHooksListener(lastingParts), context.plugin());
    var bindsTicker = context.scheduler().repeatOnMainThread(SERVER_TICK, SERVER_TICK, binds::tick);
    plugins.registerEvents(focusRecovery, context.plugin());
    load(store, tools, async, focusRecovery);
    return new SpellsPaper(tools, items, List.of(repeating, lastingTicker, bindsTicker));
  }

  /** Reserves leftover blocks, then loads Marks and binds before casting opens. */
  private static void load(
      SpellStore store, Toolbox tools, Async async, FocusReceiptRecovery focusRecovery) {
    Consumer<Throwable> failed =
        failure -> {
          async
              .logger()
              .error("Required spells state could not be loaded; shutting down server", failure);
          tools.server().shutdown();
        };
    tools
        .blocks()
        .recover(
            () ->
                async.onMain(
                    store.marks(),
                    "loading Marks",
                    marks -> {
                      tools.waypoints().restore(marks);
                      async.onMain(
                          store.foci(),
                          "loading focus binds",
                          foci -> {
                            tools.state().foci().restore(foci);
                            tools.state().markReady();
                            tools.server().getOnlinePlayers().forEach(focusRecovery::recover);
                          },
                          failed);
                    },
                    failed),
            failed);
  }

  static Set<EntityType> immune(SpellsConfig config) {
    var immune = new HashSet<EntityType>();
    for (var name : config.immuneEntities()) {
      immune.add(
          PaperNames.entityType(name)
              .orElseThrow(() -> new IllegalStateException("immune entity " + name)));
    }
    return immune;
  }

  static Fx fx(SpellsConfig config) {
    var resolved = new EnumMap<SpellKind, Fx.Resolved>(SpellKind.class);
    config
        .spells()
        .all()
        .forEach((kind, entry) ->
            resolved.put(
                kind,
                new Fx.Resolved(
                    PaperNames.particle(entry.fx().particle()).orElseThrow(),
                    PaperNames.sound(entry.fx().sound()).orElseThrow())));
    return new Fx(resolved);
  }

  /** The scroll port other modules use. */
  public SpellScrolls scrolls() {
    return items;
  }

  /**
   * Stops the tickers, removes spell projectiles, restores controlled mobs, ends every lasting
   * spell (removing its modifiers), lands everyone a spell holds aloft, removes every summon, lets
   * held projectiles fly on, drops tethers, clears personal storms, reverts every temporary block
   * and resets shifted skies.
   */
  public void stop() {
    tickers.forEach(Cancellable::cancel);
    // Spells batch 2
    tools.projectiles().clear();
    tools.mobs().releaseAll();
    // Spells batch 3
    lasting.endAll();
    // Spells batch 4
    tools.flight().endAll();
    tools.summons().removeAll();
    // Spells batch 5
    tools.binds().endAll();
    blocks.revertAll();
    for (var player : state.timeShifts().keys()) {
      var online = server.getPlayer(player);
      if (online != null) {
        online.resetPlayerTime();
      }
    }
  }
}
