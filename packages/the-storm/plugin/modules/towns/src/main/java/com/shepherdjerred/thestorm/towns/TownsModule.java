package com.shepherdjerred.thestorm.towns;

import static java.util.stream.Collectors.toUnmodifiableSet;

import com.shepherdjerred.thestorm.chat.app.ChannelRegistry;
import com.shepherdjerred.thestorm.chat.app.ChatChannel;
import com.shepherdjerred.thestorm.chat.app.Subscription;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.protection.SettledLand;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.core.world.SpawnArrivals;
import com.shepherdjerred.thestorm.core.world.SpawnTown;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.towns.adapter.db.JooqLeaseStore;
import com.shepherdjerred.thestorm.towns.adapter.db.JooqLocksStore;
import com.shepherdjerred.thestorm.towns.adapter.db.JooqPvpStore;
import com.shepherdjerred.thestorm.towns.adapter.db.JooqRecoveryStore;
import com.shepherdjerred.thestorm.towns.adapter.db.JooqTownAnalyticsRead;
import com.shepherdjerred.thestorm.towns.adapter.db.JooqTownVisits;
import com.shepherdjerred.thestorm.towns.adapter.db.JooqTownsStore;
import com.shepherdjerred.thestorm.towns.adapter.livemap.LiveMapTownMap;
import com.shepherdjerred.thestorm.towns.adapter.paper.NamedWorlds;
import com.shepherdjerred.thestorm.towns.adapter.paper.TownsPaper;
import com.shepherdjerred.thestorm.towns.adapter.paper.VisitWatch;
import com.shepherdjerred.thestorm.towns.adapter.remote.FlagsRentalGate;
import com.shepherdjerred.thestorm.towns.app.CampRenames;
import com.shepherdjerred.thestorm.towns.app.Clocks;
import com.shepherdjerred.thestorm.towns.app.HeritageRead;
import com.shepherdjerred.thestorm.towns.app.HeritageTowns;
import com.shepherdjerred.thestorm.towns.app.LockBook;
import com.shepherdjerred.thestorm.towns.app.LockService;
import com.shepherdjerred.thestorm.towns.app.MapSync;
import com.shepherdjerred.thestorm.towns.app.ParcelBook;
import com.shepherdjerred.thestorm.towns.app.PlotRentals;
import com.shepherdjerred.thestorm.towns.app.PvpService;
import com.shepherdjerred.thestorm.towns.app.RentalGate;
import com.shepherdjerred.thestorm.towns.app.Settling;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead;
import com.shepherdjerred.thestorm.towns.app.TownEvents;
import com.shepherdjerred.thestorm.towns.app.TownListings;
import com.shepherdjerred.thestorm.towns.app.TownMembership;
import com.shepherdjerred.thestorm.towns.app.TownMilestones;
import com.shepherdjerred.thestorm.towns.app.TownRead;
import com.shepherdjerred.thestorm.towns.app.TownVisitsRead;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsConfig;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageArchive;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelsConfig;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.tracks.app.Track;
import java.net.URI;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.jspecify.annotations.Nullable;

/**
 * Towns, claims, admin regions, container locks, personal PvP and the land-protection engine.
 * Publishes {@link Protection} for every other module, and draws towns on BlueMap when it is
 * installed.
 *
 * <p>Towns, locks and PvP switches are loaded before any listener is registered and before the port
 * is published, so there is no moment after enable when claimed land or a locked container is
 * unprotected. Enable waits for that load: it runs once at startup, before players can join.
 */
public final class TownsModule implements StormModule {

  /** How long enable waits for stored data before failing the module. */
  private static final long LOAD_TIMEOUT_SECONDS = 30;

  private @Nullable Runnable stopMap;
  private @Nullable Subscription nationChannel;
  private @Nullable Runnable stopPaper;
  private @Nullable FlagsRentalGate rentalGate;

  @Override
  public String id() {
    return "towns";
  }

  @Override
  public void enable(ModuleContext context) {
    if (Town.MAX_GOVERNOR_LEVEL != Track.MAX_LEVEL) {
      throw new IllegalStateException("towns and tracks disagree on the highest Governor level");
    }
    var config = context.loadConfig("towns.yml", TownsConfig.class);
    var parcelsConfig = context.loadConfig("parcels.yml", ParcelsConfig.class);
    NamedWorlds.require(context, config, parcelsConfig);
    context.database().migrate(id(), TownsModule.class.getClassLoader());
    var store = new JooqTownsStore(context.database(), context.time());
    var lockStore = new JooqLocksStore(context.database());
    var pvpStore = new JooqPvpStore(context.database());
    var state = new TownsState(new RegionIndex(config.regions()));
    var heritage =
        context.loadConfig(
            "heritage.yml", com.shepherdjerred.thestorm.towns.domain.heritage.HeritageConfig.class);
    for (var site : heritage.sites()) {
      if (context.plugin().getServer().getWorld(site.world()) == null) {
        throw new IllegalStateException("heritage world is not loaded: " + site.world());
      }
    }
    state.attachHeritage(
        new com.shepherdjerred.thestorm.towns.domain.heritage.HeritageIndex(heritage.sites()));
    var imported =
        await(store.importHeritage(heritage.sites(), context.time().instant()), "historical towns");
    if (!imported.conflicts().isEmpty()) {
      context.logger().warn("Historical towns need owner or name review: {}", imported.conflicts());
    }
    state.load(await(store.loadAll(), "towns"));
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.towns.app.OutpostStore.class,
            new com.shepherdjerred.thestorm.towns.adapter.db.JooqOutposts(
                context.database(),
                context
                    .services()
                    .require(com.shepherdjerred.thestorm.economy.app.TransactionalPayments.class),
                config.claims().expansion()));
    var renamed =
        await(
            CampRenames.apply(
                state,
                store,
                context
                    .services()
                    .require(com.shepherdjerred.thestorm.core.players.PlayerDirectory.class),
                message -> context.logger().info("{}", message)),
            "camp names");
    if (renamed > 0) {
      context.logger().info("Renamed {} camps to their founders' names", renamed);
    }
    var leases = new JooqLeaseStore(context.database());
    var parcels = new ParcelBook(parcelsConfig, context.time());
    parcels.load(await(leases.load(), "plot leases"));
    state.attachParcels(parcels);
    context.services().provide(ParcelBook.class, parcels);
    var base = System.getenv("FLAGS_URL");
    var deployment = System.getenv("FLAGS_DEPLOYMENT");
    RentalGate gate;
    if (base == null || base.isBlank() || deployment == null || deployment.isBlank()) {
      gate = player -> CompletableFuture.completedFuture(false);
    } else {
      var remote = new FlagsRentalGate(URI.create(base), deployment);
      rentalGate = remote;
      gate = remote;
    }
    var rentals =
        new PlotRentals(
            parcels,
            leases,
            context.services().require(Wallets.class),
            new PlotRentals.Dependencies(
                context.time(),
                context.random(),
                context.scheduler().mainThread(),
                gate,
                player -> {
                  var online = context.plugin().getServer().getPlayer(player);
                  return online != null && online.hasPermission(Track.SHOPKEEPER.permission(1));
                }));
    context.services().provide(PlotRentals.class, rentals);
    var pending = await(leases.pending(), "plot payments");
    var _ =
        rentals
            .recover(pending)
            .whenCompleteAsync(
                (ignored, failure) -> {
                  if (failure != null) {
                    context
                        .logger()
                        .error(
                            "Plot payments need reconciliation; affected plots remain frozen",
                            failure);
                  }
                },
                context.scheduler().mainThread());
    var book = new LockBook();
    book.reload(await(lockStore.loadAll(), "locks"));
    var clocks =
        new Clocks(
            context.time(),
            context.random(),
            context.scheduler().mainThread(),
            failure -> {
              context
                  .logger()
                  .error(
                      "Towns could not be reloaded after a failed save; stopping the server"
                          + " because land protection may be stale",
                      failure);
              context.plugin().getServer().shutdown();
            });
    var pvp = new PvpService(pvpStore, config.pvp(), clocks);
    pvp.load(await(pvpStore.loadAll(), "PvP switches"));
    var settling =
        new Settling(
            state,
            store,
            clocks,
            new com.shepherdjerred.thestorm.towns.adapter.paper.RecapEvents(
                context.services(), state, mapEvents(context, state)));
    var locks =
        new LockService(
            book,
            lockStore,
            new LockService.Dependencies(config.locks(), clocks, settling::isPlayerBusy));
    var lockSaves = new com.shepherdjerred.thestorm.towns.app.LockSaves();
    locks.watchSaves(lockSaves);
    context.services().provide(com.shepherdjerred.thestorm.towns.app.LockSaves.class, lockSaves);
    locks.modes().load(await(lockStore.loadModes(), "lock modes"));
    var reset =
        new com.shepherdjerred.thestorm.towns.adapter.db.JooqPlayerReset(context.database());
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(
            id(),
            player ->
                reset
                    .reset(player)
                    .thenRun(store::rolesChanged)
                    .thenCompose(ignored -> store.loadAll())
                    .thenAcceptAsync(state::reload, context.scheduler().mainThread())
                    .thenCompose(ignored -> lockStore.loadAll())
                    .thenAcceptAsync(book::reload, context.scheduler().mainThread())
                    .thenCompose(ignored -> leases.load())
                    .thenAcceptAsync(parcels::load, context.scheduler().mainThread())
                    .thenCompose(ignored -> pvpStore.loadAll())
                    .thenAcceptAsync(pvp::load, context.scheduler().mainThread())
                    .thenCompose(ignored -> lockStore.loadModes())
                    .thenAcceptAsync(locks.modes()::load, context.scheduler().mainThread()));
    com.shepherdjerred.thestorm.towns.adapter.paper.TownSettings.bind(
        context
            .services()
            .require(com.shepherdjerred.thestorm.core.settings.SettingsRegistry.class),
        pvp,
        locks);
    settling.onSettled(locks::flushDeferred);
    var recoveryStore = new JooqRecoveryStore(context.database());
    await(recoveryStore.migrateLockArchives(book.all()), "plot lock archives");
    // Schematic and item archive encoding is CPU work for core's bounded pool, which closes
    // with the plugin.
    var archiveExecutor = context.compute().executor();
    var spawnSites =
        heritage.archives().stream().map(HeritageArchive::spawnSite).collect(toUnmodifiableSet());
    var installed =
        TownsPaper.install(
            context,
            new TownsPaper.Loaded(settling, locks, pvp, spawnSites),
            config,
            new TownsPaper.Plots(
                parcels,
                rentals,
                recoveryStore,
                lockStore,
                await(recoveryStore.baselines(), "plot baselines"),
                await(recoveryStore.unfinished(), "plot recoveries"),
                context.loadConfig(
                    "plot-reconcile.json",
                    com.shepherdjerred.thestorm.towns.domain.parcel.PlotProtocol.class),
                archiveExecutor));
    var visits = countVisits(context, state);
    stopPaper =
        () -> {
          visits.cancel();
          installed.stop().run();
        };
    context
        .services()
        .provide(
            SpawnArrivals.class,
            new com.shepherdjerred.thestorm.towns.adapter.paper.SpawnArrivalCheck(
                config.spawnRadiusBlocks()));
    context
        .services()
        .provide(
            SpawnTown.class,
            com.shepherdjerred.thestorm.towns.adapter.paper.SpawnTownRegion.of(config.regions()));
    context.services().provide(Protection.class, installed.protection());
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.core.protection.HostileMobProtection.class,
            (com.shepherdjerred.thestorm.core.protection.HostileMobProtection)
                installed.protection());
    context.services().provide(SettledLand.class, installed.settled());
    com.shepherdjerred.thestorm.towns.adapter.paper.TownFriendAccess.install(
        context, settling, locks);
    context.services().provide(TownRead.class, new TownListings(state));
    context.services().provide(HeritageRead.class, new HeritageTowns(state));
    context.services().provide(com.shepherdjerred.thestorm.towns.app.TownRoles.class, store);
    context
        .services()
        .provide(
            TownAnalyticsRead.class, new JooqTownAnalyticsRead(context.database(), context.time()));
    context.services().provide(TownMembership.class, state);
    context
        .services()
        .find(ChannelRegistry.class)
        .ifPresent(channels ->
            nationChannel =
                channels.registerMembership(ChatChannel.NATION, state.land().nations()::audience));
    registerCapture(context, state);
    context.services().provide(TownMilestones.class, installed.milestones());
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.towns.app.LandRead.class,
            (world, x, y, z) ->
                state.landAt(world, x, y, z)
                    instanceof com.shepherdjerred.thestorm.towns.domain.land.Land.Wilderness);
    context
        .logger()
        .info(
            "{} towns, {} locks and {} admin regions loaded",
            state.towns().size(),
            book.all().size(),
            config.regions().size());
  }

  private static Cancellable countVisits(ModuleContext context, TownsState state) {
    var store = new JooqTownVisits(context.database());
    context.services().provide(TownVisitsRead.class, store);
    return new VisitWatch(
            new VisitWatch.Places(
                context.plugin().getServer(),
                state,
                context.services().require(SealedWorlds.class)),
            store,
            context.time(),
            context.logger())
        .start(context.scheduler());
  }

  /** Draws towns on BlueMap when it is installed; otherwise nothing listens. */
  private static void registerCapture(ModuleContext context, TownsState state) {
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.capture.CaptureInspection.class)
        .register(
            "wilderness",
            area -> {
              for (var x = area.minX(); x <= area.maxX(); x++)
                for (var y = area.minY(); y <= area.maxY(); y++)
                  for (var z = area.minZ(); z <= area.maxZ(); z++)
                    if (!(state.landAt(area.world(), x, y, z)
                        instanceof com.shepherdjerred.thestorm.towns.domain.land.Land.Wilderness))
                      return "false";
              return "true";
            });
  }

  private TownEvents mapEvents(ModuleContext context, TownsState state) {
    var server = context.plugin().getServer();
    if (server.getPluginManager().getPlugin("BlueMap") == null) {
      return TownEvents.NONE;
    }
    var liveMap = new LiveMapTownMap(server);
    var sync =
        new MapSync(
            state,
            liveMap,
            id -> {
              var name = server.getOfflinePlayer(id).getName();
              return name == null ? TownsCopy.commonUnknownPlayer() : name;
            });
    liveMap.start(context.scheduler(), sync::redrawAll);
    stopMap = liveMap::stop;
    return sync;
  }

  @Override
  public void disable() {
    if (nationChannel != null) {
      nationChannel.cancel();
      nationChannel = null;
    }
    var gate = rentalGate;
    if (gate != null) {
      gate.close();
      rentalGate = null;
    }
    var paper = stopPaper;
    if (paper != null) {
      paper.run();
      stopPaper = null;
    }
    var stop = stopMap;
    if (stop != null) {
      stop.run();
      stopMap = null;
    }
  }

  private static <T> T await(CompletableFuture<T> load, String what) {
    try {
      return load.get(LOAD_TIMEOUT_SECONDS, TimeUnit.SECONDS);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException("interrupted while loading " + what, e);
    } catch (ExecutionException | TimeoutException e) {
      throw new IllegalStateException("could not load " + what, e);
    }
  }
}
