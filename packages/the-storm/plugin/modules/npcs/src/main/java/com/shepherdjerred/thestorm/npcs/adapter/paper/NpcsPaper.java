package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.NpcNames;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.season.ActiveSeasons;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.npcs.app.ActionRegistry;
import com.shepherdjerred.thestorm.npcs.app.ContentSource;
import com.shepherdjerred.thestorm.npcs.app.DialogPresenter;
import com.shepherdjerred.thestorm.npcs.app.DialogueRegistry;
import com.shepherdjerred.thestorm.npcs.app.MarkerService;
import com.shepherdjerred.thestorm.npcs.app.NpcActions;
import com.shepherdjerred.thestorm.npcs.app.NpcCatalog;
import com.shepherdjerred.thestorm.npcs.app.NpcStateStore;
import com.shepherdjerred.thestorm.npcs.app.NpcTalk;
import com.shepherdjerred.thestorm.npcs.app.Trainer;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceConfig;
import com.shepherdjerred.thestorm.npcs.domain.config.NpcsConfig;
import com.shepherdjerred.thestorm.npcs.domain.movement.PathFollower;
import com.shepherdjerred.thestorm.npcs.domain.work.ProfessionFile;
import com.shepherdjerred.thestorm.shops.app.ServerShops;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.time.Duration;
import java.util.Optional;
import java.util.concurrent.Executor;
import java.util.function.Function;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;

/**
 * Hooks the NPCs into Paper: reconciles Citizens bodies, starts the per-tick walker, and registers
 * the listener and {@code /stormnpc}.
 */
public final class NpcsPaper {

  private static final Duration TICK = Duration.ofMillis(50);
  private static final Duration PET_TICK = Duration.ofMillis(500);

  private NpcsPaper() {}

  /**
   * What the app layer built.
   *
   * @param source reads the content files again for {@code /stormnpc reload}: called on the main
   *     thread (to snapshot the loaded worlds), and the source it returns runs on {@code reader}
   * @param reader where content files are read, off the main thread
   */
  public record Parts(
      NpcCatalog catalog,
      DialogueRegistry dialogues,
      ActionRegistry actions,
      Trainer trainer,
      Supplier<ContentSource> source,
      Executor reader,
      NpcStateStore state,
      AmbienceConfig ambience,
      Optional<ProfessionFile> professions) {}

  /**
   * The Paper services that are swapped out in tests, where MockBukkit does not implement them.
   *
   * @param tickets the NPC chunk holds, on core's shared chunk tickets
   * @param presenter the dialog renderer
   */
  public record Hooks(HeldChunks tickets, DialogPresenter presenter, NpcBodies bodies) {

    /** The real ones. */
    public static Hooks paper(ModuleContext context, NpcsConfig config) {
      var server = context.plugin().getServer();
      return new Hooks(
          HeldChunks.paper(server, context.services().require(ChunkTickets.class)),
          new PaperDialogPresenter(
              server, context.scheduler(), Duration.ofMinutes(config.dialog().lifetimeMinutes())),
          new CitizensBodies(
              context.plugin(), context.scheduler(), NpcKeys.of(context.plugin()), config));
    }
  }

  /** What is running, for other modules and for shutdown. */
  public record Installed(
      MarkerService markers,
      Cancellable shutdown,
      com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.Handler reset,
      Function<String, Optional<Location>> locations) {}

  public static Installed install(
      ModuleContext context, NpcsConfig config, Parts parts, Hooks hooks) {
    var plugin = context.plugin();
    var server = plugin.getServer();
    var keys = NpcKeys.of(plugin);
    var seasons = context.services().require(ActiveSeasons.class);
    // The seasonal calendar registers later and checks these events exist.
    seasons.reference("npcs", parts.catalog().content().seasons());
    var world =
        new NpcWorld(
            new NpcWorld.Parts(server, hooks.bodies(), hooks.tickets(), context.logger(), seasons),
            parts.catalog(),
            config,
            new PathFollower(config.movement(), context.random()));
    context
        .services()
        .find(ServerShops.class)
        .ifPresent(shops -> registerShops(shops, parts.actions(), world));
    context
        .services()
        .require(NpcNames.class)
        .register(entity ->
            world
                .npcOf(entity)
                .or(() -> world.riderOf(entity))
                .map(npc -> Component.text(npc.name())));
    var displays = new MarkerEntities(plugin, keys, config.markers(), world::location);
    var markers = new MarkerService(parts.catalog(), displays);
    world.attach(displays, markers);
    var talk =
        new NpcTalk(
            new NpcTalk.Wiring(
                parts.catalog(),
                parts.dialogues(),
                parts.actions(),
                hooks.presenter(),
                config.dialog().continueLabel(),
                context.time(),
                Duration.ofSeconds(config.dialog().holdSeconds()),
                world::near,
                context.scheduler().mainThread(),
                context.logger()),
            parts.trainer());
    world.attachListeners(talk::listeners);
    var combat = new NpcCombat(world, config, context, parts.state());
    world.attachCombat(combat, npc -> talk.interrupt(npc, server::getPlayer));
    var ambience = new NpcAmbience(parts.ambience(), world, parts.catalog(), context.random());
    ambience.registerGiftActions(parts.actions());
    world.attachAmbience(ambience);
    var professions =
        parts.professions().map(file -> new NpcProfessions(context, parts.catalog(), file));
    professions.ifPresent(work -> {
      work.initialize();
      world.attachProfessions(work);
    });
    hooks.bodies().start(world::reconcileWhenReady, world::bodyLoaded);
    server
        .getPluginManager()
        .registerEvents(new NpcListener(world, talk, markers, server.getPluginManager()), plugin);
    var pets = new NpcPets(plugin, parts.catalog(), world);
    server.getPluginManager().registerEvents(pets, plugin);
    var petTicker = context.scheduler().repeatOnMainThread(PET_TICK, PET_TICK, pets::tick);
    var ticker =
        context
            .scheduler()
            .repeatOnMainThread(
                TICK,
                TICK,
                () -> {
                  professions.ifPresent(NpcProfessions::tick);
                  if (hooks.bodies().ready()) world.tick();
                });
    var commands =
        new NpcCommands(
            new NpcCommands.Wiring(
                parts.catalog(),
                world,
                parts.actions(),
                parts.source(),
                parts.reader(),
                context.scheduler().mainThread(),
                context.logger()));
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> commands.register(context.commands(event.registrar())));
    combat.initialize();
    return new Installed(
        markers,
        () -> {
          ticker.cancel();
          petTicker.cancel();
          pets.shutdown();
          world.shutdown();
        },
        combat::reset,
        world::location);
  }

  private static void registerShops(ServerShops shops, NpcActions actions, NpcWorld world) {
    for (var catalog : shops.catalogIds()) {
      actions.register(
          "shops.open." + catalog,
          (player, npc) ->
              world
                  .location(npc.id())
                  .ifPresent(location -> shops.open(player, catalog, location)));
    }
  }
}
