package com.shepherdjerred.thestorm.essentials;

import com.shepherdjerred.thestorm.core.livemap.LiveMapPoints;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.players.Nicknames;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.ReplacedWorldData;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqBackStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqEssentialsNameRead;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqHomeImport;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqHomeStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqKitClaimStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqModerationLogStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqPlayerStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqTeleportAttemptStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqTeleportUsageStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqWarpStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.ReplacedWorldPlaces;
import com.shepherdjerred.thestorm.essentials.adapter.files.FieldGuides;
import com.shepherdjerred.thestorm.essentials.adapter.files.HistoricalHomeCatalog;
import com.shepherdjerred.thestorm.essentials.adapter.files.SavedRespawn;
import com.shepherdjerred.thestorm.essentials.adapter.paper.EntryGuard;
import com.shepherdjerred.thestorm.essentials.adapter.paper.EssentialsPaper;
import com.shepherdjerred.thestorm.essentials.app.AfkStatus;
import com.shepherdjerred.thestorm.essentials.app.AfkTracker;
import com.shepherdjerred.thestorm.essentials.app.EssentialsNameRead;
import com.shepherdjerred.thestorm.essentials.app.GuardRegistry;
import com.shepherdjerred.thestorm.essentials.app.HomeSignals;
import com.shepherdjerred.thestorm.essentials.app.ModerationService;
import com.shepherdjerred.thestorm.essentials.app.PlayerDirectory;
import com.shepherdjerred.thestorm.essentials.app.TeleportGuards;
import com.shepherdjerred.thestorm.essentials.app.TeleportPayments;
import com.shepherdjerred.thestorm.essentials.app.WarpDirectory;
import com.shepherdjerred.thestorm.essentials.app.store.HomeStore;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import com.shepherdjerred.thestorm.essentials.domain.config.EssentialsConfig;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPricer;
import java.nio.file.Path;
import java.util.concurrent.CompletableFuture;
import java.util.function.Function;
import net.kyori.adventure.text.Component;
import org.jspecify.annotations.Nullable;

/**
 * Spawn, homes, {@code /tpa}, {@code /back}, warps, kits, the rules book, AFK and kicks and bans:
 * The Storm's replacement for EssentialsX and LiteBans. Teleports are paid in crystals through the
 * economy module and checked against land protection from the towns module; both must be enabled
 * first.
 *
 * <p>Publishes {@link TeleportGuards} (other modules add rules such as "not in combat"), {@link
 * AfkStatus}, {@link HomeStore} and {@link HomeSignals}.
 */
public final class EssentialsModule implements StormModule {

  private final Function<ModuleContext, Path> levelDirectory;
  private @Nullable EssentialsPaper paper;
  private @Nullable Cancellable liveMap;

  public EssentialsModule() {
    this(context -> context.plugin().getServer().getLevelDirectory());
  }

  /** The level directory is supplied at composition time, before asynchronous file discovery. */
  public EssentialsModule(Function<ModuleContext, Path> levelDirectory) {
    this.levelDirectory = levelDirectory;
  }

  @Override
  public String id() {
    return "essentials";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("essentials.yml", EssentialsConfig.class);
    var content = new EssentialsPaper.Content(config, FieldGuides.load());
    context.database().migrate(id(), getClass().getClassLoader());
    ReplacedWorldData.clear(context, id(), ReplacedWorldPlaces::clear);
    var database = context.database();
    var wallets = context.services().require(Wallets.class);
    var protection = context.services().require(Protection.class);
    var sealed = context.services().require(SealedWorlds.class);

    var guards = new GuardRegistry();
    var afk =
        new AfkTracker(
            context.time(), config.afkTimeout(), context.analytics(), config.idleExemptPlayers());
    context.services().provide(TeleportGuards.class, guards);
    context.services().provide(AfkStatus.class, afk);
    context.services().provide(com.shepherdjerred.thestorm.essentials.app.ActivityFeed.class, afk);

    var moderation = ModerationService.load(new JooqModerationLogStore(database), context.time());
    context.services().provide(ModerationService.class, moderation);
    var players =
        PlayerDirectory.load(
            new JooqPlayerStore(database),
            name -> context.services().find(Nicknames.class).flatMap(names -> names.named(name)));
    var staff =
        new com.shepherdjerred.thestorm.essentials.app.StaffState(
            new com.shepherdjerred.thestorm.essentials.adapter.db.JooqStaffStore(database));
    context.services().provide(com.shepherdjerred.thestorm.essentials.app.StaffState.class, staff);
    var reset = new com.shepherdjerred.thestorm.essentials.adapter.db.JooqPlayerReset(database);
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(
            id(),
            player ->
                moderation
                    .reset(() -> reset.reset(player, context.time().instant()))
                    .thenRun(() -> {
                      players.forget(player);
                      staff.forget(player.toString());
                    })
                    .thenRunAsync(
                        () ->
                            context
                                .services()
                                .require(
                                    com.shepherdjerred.thestorm.essentials.app.TpaToggles.class)
                                .forget(player),
                        context.scheduler().mainThread()));
    var destinations =
        new com.shepherdjerred.thestorm.essentials.app.RuntimeDestinations(staff, config.spawn());
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.essentials.app.RuntimeDestinations.class, destinations);
    EntryGuard.install(context, guards, destinations);
    var warps = WarpDirectory.load(new JooqWarpStore(database));
    liveMap = startLiveMap(context, destinations, warps);
    logLoad(context, moderation.loaded(), "the moderation log");
    logLoad(context, players.loaded(), "known players");
    logLoad(context, warps.loaded(), "warps");

    var payments =
        new TeleportPayments(
            new TeleportPricer(config.teleports().pricing()),
            new TeleportPayments.Stores(
                new JooqTeleportUsageStore(database),
                new JooqTeleportAttemptStore(database),
                com.shepherdjerred.thestorm.essentials.adapter.paper.TeleportProof.reader(context)),
            wallets,
            context.time());
    logLoad(context, payments.loaded(), "pending teleport charges");
    var historical = new JooqHomeImport(database);
    var savedRespawns = SavedRespawn.load(levelDirectory.apply(context), context.compute());
    var historicalReady =
        context
            .compute()
            .submit(HistoricalHomeCatalog::load)
            .thenCompose(homes ->
                savedRespawns.thenCompose(scan -> {
                  if (!scan.problems().isEmpty())
                    throw new IllegalStateException(
                        "Cannot restore homes with unreadable player respawns: " + scan.problems());
                  var nativeOwners =
                      scan.found().stream()
                          .map(SavedRespawn.Found::player)
                          .collect(java.util.stream.Collectors.toUnmodifiableSet());
                  return historical
                      .importHomes(homes)
                      .thenCompose(ignored -> historical.importBeds(homes, nativeOwners));
                }))
            .thenAccept(count -> {});
    logLoad(context, historicalReady, "historical homes");
    var stores =
        new EssentialsPaper.Stores(
            new JooqHomeStore(database, historicalReady),
            new JooqBackStore(database),
            new JooqKitClaimStore(database),
            new com.shepherdjerred.thestorm.essentials.adapter.db.JooqTpaToggleStore(database));
    var homeSignals = new HomeSignals();
    context.services().provide(HomeStore.class, stores.homes());
    context
        .services()
        .provide(EssentialsNameRead.class, new JooqEssentialsNameRead(context.database()));
    context.services().provide(HomeSignals.class, homeSignals);
    paper =
        EssentialsPaper.start(
            context,
            content,
            new EssentialsPaper.App(
                payments,
                guards,
                afk,
                moderation,
                players,
                warps,
                stores,
                protection,
                sealed,
                savedRespawns),
            homeSignals);
  }

  @Override
  public void disable() {
    if (liveMap != null) {
      liveMap.cancel();
      liveMap = null;
    }
    if (paper != null) {
      paper.stop();
      paper = null;
    }
  }

  private static Cancellable startLiveMap(
      ModuleContext context,
      com.shepherdjerred.thestorm.essentials.app.RuntimeDestinations destinations,
      WarpDirectory warps) {
    var warpPoints =
        LiveMapPoints.start(
            context,
            "thestorm-warps",
            EssentialsCopy.mapSetWarps(),
            () ->
                warps.names().stream()
                    .flatMap(name -> warps.find(name).stream())
                    .map(warp -> point(warp.name().value(), warp.name().value(), warp.position()))
                    .toList());
    var spawn =
        LiveMapPoints.start(
            context,
            "thestorm-spawn",
            EssentialsCopy.mapSetSpawn(),
            () ->
                java.util.List.of(
                    point("spawn", EssentialsCopy.mapSpawnLabel(), destinations.spawn())));
    return () -> {
      warpPoints.cancel();
      spawn.cancel();
    };
  }

  private static LiveMapPoints.Point point(
      String id, String label, com.shepherdjerred.thestorm.essentials.domain.place.Position pos) {
    return new LiveMapPoints.Point(id, pos.world(), pos.x(), pos.y(), pos.z(), label);
  }

  private static void logLoad(ModuleContext context, CompletableFuture<Void> load, String what) {
    var _ =
        load.whenComplete((done, failure) -> {
          if (failure != null) {
            context.logger().error(Component.text("essentials could not load " + what), failure);
          }
        });
  }
}
