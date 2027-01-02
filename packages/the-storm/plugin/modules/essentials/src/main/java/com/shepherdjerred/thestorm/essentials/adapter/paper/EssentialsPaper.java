package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.economy.app.EarningTips;
import com.shepherdjerred.thestorm.essentials.adapter.files.FieldGuides;
import com.shepherdjerred.thestorm.essentials.adapter.files.SavedRespawn;
import com.shepherdjerred.thestorm.essentials.app.AfkTracker;
import com.shepherdjerred.thestorm.essentials.app.GuardRegistry;
import com.shepherdjerred.thestorm.essentials.app.HomeSignals;
import com.shepherdjerred.thestorm.essentials.app.ModerationService;
import com.shepherdjerred.thestorm.essentials.app.PlayerDirectory;
import com.shepherdjerred.thestorm.essentials.app.TeleportPayments;
import com.shepherdjerred.thestorm.essentials.app.TpaDesk;
import com.shepherdjerred.thestorm.essentials.app.WarpDirectory;
import com.shepherdjerred.thestorm.essentials.app.store.BackStore;
import com.shepherdjerred.thestorm.essentials.app.store.HomeStore;
import com.shepherdjerred.thestorm.essentials.app.store.KitClaimStore;
import com.shepherdjerred.thestorm.essentials.domain.config.EssentialsConfig;
import com.shepherdjerred.thestorm.returning.app.LegacyPlayers;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Predicate;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;

/** Wires essentials into Paper: commands, listeners, permissions and periodic checks. */
public final class EssentialsPaper {

  private static final Duration SWEEP_EVERY = Duration.ofSeconds(5);

  private final List<Listener> listeners;
  private final List<Cancellable> tasks;
  private final TeleportFlow flow;
  private final EssentialsPermissions permissions;
  private final StaffPaper staff;

  private EssentialsPaper(
      List<Listener> listeners,
      List<Cancellable> tasks,
      TeleportFlow flow,
      EssentialsPermissions permissions,
      StaffPaper staff) {
    this.listeners = List.copyOf(listeners);
    this.tasks = List.copyOf(tasks);
    this.flow = flow;
    this.permissions = permissions;
    this.staff = staff;
  }

  /**
   * The app-layer services the adapters use.
   *
   * @param payments teleport pricing and charging
   * @param guards teleport guards from other modules
   * @param afk away status
   * @param moderation kicks, bans, warnings and the audit log
   * @param players last-known player names
   * @param warps server warps
   * @param stores storage the commands read and write directly
   * @param protection land protection from the towns module
   */
  public record App(
      TeleportPayments payments,
      GuardRegistry guards,
      AfkTracker afk,
      ModerationService moderation,
      PlayerDirectory players,
      WarpDirectory warps,
      Stores stores,
      Protection protection,
      SealedWorlds sealed,
      CompletableFuture<SavedRespawn.Scan> savedRespawns) {}

  /**
   * Storage used directly by commands and listeners.
   *
   * @param homes players' homes
   * @param back {@code /back} history
   * @param kitClaims kit claims
   * @param tpaToggles who turned teleport requests off
   */
  public record Stores(
      HomeStore homes,
      BackStore back,
      KitClaimStore kitClaims,
      com.shepherdjerred.thestorm.essentials.app.store.TpaToggleStore tpaToggles) {}

  /**
   * Registers everything. Throws if the configured kits name unknown items or enchantments, or the
   * spawn is unsafe. An unloaded existing spawn is checked asynchronously with logins held closed.
   */
  public static EssentialsPaper start(
      ModuleContext context, Content content, App app, HomeSignals homes) {
    var config = content.config();
    var server = context.plugin().getServer();
    var runtime =
        new PaperRuntime(
            server, context.scheduler(), context.time(), context.logger(), context.analytics());
    var maintenance = new MaintenanceCommands(runtime);
    var spawnPreparation = SpawnPreparation.start(context, config);
    var kitItems = KitItems.build(config.kits());
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.core.home.DefaultHome.class,
            new PaperDefaultHome(
                app.stores().homes(), app.protection(), app.sealed(), config.homeLimit()));
    var kits =
        new PlayerCommands.Kits(
            config.kits(),
            app.stores().kitClaims(),
            new KitDeliveries(
                new KitDeliveries.Parts(
                    runtime,
                    app.stores().kitClaims(),
                    kitItems,
                    context.plugin(),
                    app.sealed(),
                    com.shepherdjerred.thestorm.core.snapshot.DeliveryProof.paced(context))));
    var permissions = new EssentialsPermissions(server.getPluginManager());
    permissions.register();

    var teleports = config.teleports();
    var back =
        new BackRecorder(runtime, app.stores().back(), teleports.backHistorySize(), app.sealed());
    var destinations =
        context
            .services()
            .require(com.shepherdjerred.thestorm.essentials.app.RuntimeDestinations.class);
    var placements = new com.shepherdjerred.thestorm.essentials.app.NewcomerPlacements();
    context
        .services()
        .provide(com.shepherdjerred.thestorm.essentials.app.NewcomerPlacements.class, placements);
    var beds = new BedHomes();
    var generated = com.shepherdjerred.thestorm.core.world.GeneratedWorlds.from(context.services());
    var flow =
        new TeleportFlow(
            runtime,
            new TeleportFlow.Services(
                app.payments(),
                app.guards(),
                app.protection(),
                back,
                app.sealed(),
                context.services().require(com.shepherdjerred.thestorm.core.world.WorldExits.class),
                context
                    .services()
                    .require(com.shepherdjerred.thestorm.core.world.SpawnArrivals.class),
                destinations.spawn(),
                config.newcomerSpawn(),
                context
                    .services()
                    .require(com.shepherdjerred.thestorm.core.players.VisitPass.class),
                context
                    .services()
                    .require(com.shepherdjerred.thestorm.core.world.TravelIntents.class),
                context.services().require(EarningTips.class)),
            teleports.warmup());
    context
        .services()
        .provide(com.shepherdjerred.thestorm.essentials.app.TeleportTravel.class, flow);
    flow.arrivalProof(com.shepherdjerred.thestorm.core.snapshot.DeliveryProof.paced(context));
    app.sealed().sessions().registerOperation(flow::isBusy);
    server
        .getServicesManager()
        .register(
            com.shepherdjerred.thestorm.core.snapshot.ReturnLanding.class,
            new SurvivalReturns(app.protection(), app.sealed(), destinations),
            context.plugin(),
            org.bukkit.plugin.ServicePriority.Normal);
    var tpa =
        new TpaDesk(
            context.time(),
            teleports.tpaRules(),
            com.shepherdjerred.thestorm.core.players.IgnoreLookup.from(context.services()));
    var tpaToggles =
        new com.shepherdjerred.thestorm.essentials.app.TpaToggles(
            tpa, app.stores().tpaToggles(), context.scheduler().mainThread());
    var _ =
        tpaToggles
            .load()
            .whenComplete((loaded, failure) -> {
              if (failure != null) {
                context
                    .logger()
                    .error("essentials could not load teleport request settings", failure);
              }
            });
    context
        .services()
        .provide(com.shepherdjerred.thestorm.essentials.app.TpaToggles.class, tpaToggles);
    TeleportRequestSettings.bind(
        context
            .services()
            .require(com.shepherdjerred.thestorm.core.settings.SettingsRegistry.class),
        tpaToggles);
    var staff =
        new StaffPaper(
            context,
            context.services().require(com.shepherdjerred.thestorm.essentials.app.StaffState.class),
            app,
            tpa);
    var safe = new SafeTracker();

    var teleportCommands =
        new TeleportCommands(
            runtime,
            flow,
            new TeleportCommands.Places(
                app.stores().homes(),
                app.warps(),
                app.stores().back(),
                app.protection(),
                app.sealed(),
                destinations,
                beds,
                homes,
                new SharedHomes.Scope(app.stores().homes(), app.players(), context.services())),
            config);
    var tpaCommands =
        new TpaCommands(
            runtime,
            flow,
            tpa,
            new TpaCommands.Scope(
                new TpaCommands.Rollout(
                    teleports.tpaTimeout(),
                    context
                        .services()
                        .require(com.shepherdjerred.thestorm.core.expansion.ManagedGameplay.class)),
                context.services(),
                staff.tools(),
                tpaToggles));
    var teleportInfo = new TeleportInfoCommands(runtime, flow);
    var playerCommands =
        new PlayerCommands(
            runtime,
            new PlayerCommands.Reference(
                KitItems.readable(config.rules()),
                KitItems.readable(config.kits().guide()),
                com.shepherdjerred.thestorm.essentials.domain.kit.KitGuide.lines(
                    config.kits().starterKit())),
            app.afk());
    var utilityCommands = new PlayerUtilityCommands(server, app.sealed(), context.services());
    var docsCommands = new DocsCommands(content.guides(), app.sealed());
    var moderationCommands =
        new ModerationCommands(runtime, app.moderation(), app.players(), context);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> {
              var commands = context.commands(event.registrar());
              teleportCommands.register(commands);
              tpaCommands.register(commands);
              teleportInfo.register(commands);
              playerCommands.register(commands);
              docsCommands.register(commands);
              utilityCommands.register(commands);
              maintenance.register(commands);
              moderationCommands.register(commands);
              staff.register(commands);
            });

    var newcomers = new NewcomerStart(server, context.logger(), config.newcomerSpawn());
    var afkListener = new AfkListener(runtime, app.afk(), playerCommands);
    List<Listener> listeners =
        List.of(
            spawnPreparation,
            maintenance,
            new FieldGuideGuard(),
            new TeleportListener(
                runtime, flow, new TeleportListener.Places(back, safe, destinations, beds)),
            new BedListener(
                runtime,
                app.stores().homes(),
                beds,
                new BedListener.Policy(config.homeLimit(), homes, generated)),
            newcomers,
            new StrandedPlayers(server, destinations, app.savedRespawns()),
            new ReturnListener(
                context,
                runtime,
                new com.shepherdjerred.thestorm.essentials.adapter.db.JooqReturnCharges(
                    context.database()),
                flow),
            new BanListener(runtime, app.moderation()),
            moderationCommands.warnings(),
            new SessionListener(
                runtime,
                app.players(),
                new SessionListener.Presence(app.afk(), tpa, flow, safe),
                new SessionListener.Arrival(newcomers, kits, placements, legacyWelcome(context))),
            afkListener);
    listeners.forEach(
        listener -> server.getPluginManager().registerEvents(listener, context.plugin()));
    var scheduler = context.scheduler();
    var backfill =
        new BedBackfill(
            new BedBackfill.Sources(
                runtime,
                app.stores().homes(),
                beds,
                app.savedRespawns(),
                app.sealed(),
                generated,
                homes));
    backfill.start();
    var tasks =
        List.of(
            scheduler.repeatOnMainThread(SWEEP_EVERY, SWEEP_EVERY, afkListener::sweep),
            scheduler.repeatOnMainThread(SWEEP_EVERY, SWEEP_EVERY, tpaCommands::expire),
            backfill);
    return new EssentialsPaper(listeners, tasks, flow, permissions, staff);
  }

  /** Configuration and bundled field guides loaded at module enable. */
  public record Content(EssentialsConfig config, FieldGuides guides) {}

  /**
   * Legacy (OG) players, whom the returning module welcomes back itself; nobody when that module is
   * off.
   */
  private static Predicate<UUID> legacyWelcome(ModuleContext context) {
    return context
        .services()
        .find(LegacyPlayers.class)
        .<Predicate<UUID>>map(legacy -> legacy::isLegacy)
        .orElse(player -> false);
  }

  /** Stops everything started here except commands, which Paper keeps until shutdown. */
  public void stop() {
    tasks.forEach(Cancellable::cancel);
    flow.cancelAll();
    listeners.forEach(HandlerList::unregisterAll);
    permissions.unregister();
    staff.stop();
  }
}
