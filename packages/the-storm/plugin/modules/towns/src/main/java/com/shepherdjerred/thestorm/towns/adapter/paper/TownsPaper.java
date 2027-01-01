package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.protection.SettledLand;
import com.shepherdjerred.thestorm.core.towns.NamedTown;
import com.shepherdjerred.thestorm.core.towns.TownDirectory;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.towns.app.ArenaRegions;
import com.shepherdjerred.thestorm.towns.app.LockService;
import com.shepherdjerred.thestorm.towns.app.LocksStore;
import com.shepherdjerred.thestorm.towns.app.MembershipService;
import com.shepherdjerred.thestorm.towns.app.ParcelBook;
import com.shepherdjerred.thestorm.towns.app.PlotRentals;
import com.shepherdjerred.thestorm.towns.app.PvpService;
import com.shepherdjerred.thestorm.towns.app.RecoveryStore;
import com.shepherdjerred.thestorm.towns.app.Settling;
import com.shepherdjerred.thestorm.towns.app.StaffGrantService;
import com.shepherdjerred.thestorm.towns.app.TownClaimLimits;
import com.shepherdjerred.thestorm.towns.app.TownMilestones;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.app.Treasury;
import com.shepherdjerred.thestorm.towns.domain.TownsConfig;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimLimits;
import com.shepherdjerred.thestorm.towns.domain.claiming.Claiming;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.lock.JoinShareNotice;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelsConfig;
import com.shepherdjerred.thestorm.towns.domain.parcel.PlotRecovery;
import com.shepherdjerred.thestorm.towns.domain.parcel.ProtectedParcel;
import com.shepherdjerred.thestorm.towns.domain.protection.DenialThrottle;
import com.shepherdjerred.thestorm.towns.domain.protection.OwnerAlerts;
import com.shepherdjerred.thestorm.towns.domain.protection.ProtectionEngine;
import com.shepherdjerred.thestorm.towns.domain.world.Neighbourhood;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import com.shepherdjerred.thestorm.tracks.app.TrackSignals;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.HashMap;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.concurrent.Executor;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.event.Listener;

/**
 * Hooks towns into Paper: builds the use cases, registers every protection and lock listener and
 * the commands, and returns the {@link Protection} port for other modules. It needs the economy's
 * {@link Wallets} and {@link MoneyFormatter}, the tracks' {@link TrackLevels} and core's {@link
 * PlayerDirectory}.
 */
public final class TownsPaper {

  private TownsPaper() {}

  /**
   * What towns loaded before Paper is involved.
   *
   * @param settling the towns and their storage
   * @param locks every lock and its storage
   * @param pvp players' own PvP switches
   * @param spawnSites archive spawn sites that keep players fed and quicker
   */
  public record Loaded(
      Settling settling, LockService locks, PvpService pvp, Set<String> spawnSites) {}

  /** The protection and settled-land ports published for other modules. */
  public record Installed(
      Protection protection, SettledLand settled, TownMilestones milestones, Runnable stop) {}

  public record Plots(
      ParcelBook book,
      PlotRentals rentals,
      RecoveryStore store,
      LocksStore locks,
      List<RecoveryStore.Baseline> baselines,
      List<PlotRecovery> unfinished,
      com.shepherdjerred.thestorm.towns.domain.parcel.PlotProtocol protocol,
      Executor archives) {}

  public static Installed install(
      ModuleContext context, Loaded loaded, TownsConfig config, Plots plots) {
    var server = context.plugin().getServer();
    requireWorlds(server, config);
    SpawnListener.requireSpawnReasons(config);
    var services = context.services();
    var levels = new GovernorLevels(server, services.require(TrackLevels.class));
    var names = new Names(server, services.require(PlayerDirectory.class), context.scheduler());
    var state = loaded.settling().state();
    var lockFriends = new LockFriends(services);
    state.attachFriends(lockFriends);
    var claiming =
        new Claiming(
            config.claims(),
            ClaimLimits.holding(config.claims().limits(), config.camps().chunks()));
    var towns = new TownService(loaded.settling(), claiming, levels);
    services.provide(TownClaimLimits.class, towns.claimLimits(context.scheduler().mainThread()));
    new GrantSupport(context, towns, loaded.locks()).install();
    towns.onShared((actor, other) ->
        services
            .find(com.shepherdjerred.thestorm.core.players.FriendDiscovery.class)
            .ifPresent(tips -> tips.shared(actor, other, false)));
    services
        .require(TrackSignals.class)
        .subscribePurchases(grant -> onTrackPurchased(server, towns, config, grant));
    var sharedLocks = sharedLocksNotice(server, state, loaded.locks());
    var members =
        new MembershipService(
            loaded.settling(),
            config.membership(),
            new MembershipService.Hooks(
                levels,
                claiming.limits(),
                MembershipService.Departures.NONE,
                loaded.locks()::isSettling,
                (town, player, inviter) -> {
                  towns.milestones().memberJoined(town, player);
                  inviter.ifPresent(towns.milestones()::invitationAccepted);
                  sharedLocks.joined(town, player, inviter);
                },
                towns.milestones()::memberInvited),
            config.camps().members());
    var treasury = new Treasury(towns, members, services.require(Wallets.class));
    var _ =
        treasury
            .recoverPayouts()
            .whenCompleteAsync(
                (ignored, failure) -> {
                  if (failure != null) {
                    context
                        .logger()
                        .error("A deleted town still has a pending treasury payout", failure);
                  }
                },
                context.scheduler().mainThread());
    var engine = new ProtectionEngine(state, loaded.pvp());
    var notices =
        new Notices(
            state,
            new Notices.Rates(
                new DenialThrottle(config.denialCooldownMillis()),
                new OwnerAlerts(OwnerAlerts.COOLDOWN_MILLIS)),
            new Notices.Clock(context.time(), context.scheduler()),
            new Notices.Delivery(
                server, services.require(PlayerDirectory.class), services, context.logger()));
    var plugin = context.plugin();
    var culprits =
        new Culprits(
            new Culprits.Keys(
                new NamespacedKey(plugin, "wither_builder"),
                new NamespacedKey(plugin, "cloud_thrower"),
                new NamespacedKey(plugin, "cloud_origin")),
            config.grief().thrownItemMemoryTicks());
    var sealed = services.require(SealedWorlds.class);
    var arenas = new ArenaRegions(state.regions());
    services.provide(ArenaRegions.class, arenas);
    var guard = new Guard(new Guard.Parts(state, engine, notices, culprits, sealed), arenas);
    var baselines = new HashMap<String, RecoveryStore.Baseline>();
    for (var baseline : plots.baselines()) {
      var definition =
          plots
              .book()
              .byId(baseline.parcelId())
              .orElseThrow(() ->
                  new IllegalStateException(
                      "stored baseline has no configured plot " + baseline.parcelId()));
      if (!baseline
          .definitionHash()
          .equals(
              com.shepherdjerred.thestorm.towns.domain.parcel.ParcelFingerprint.of(definition))) {
        throw new IllegalStateException(
            "configured plot geometry changed for " + baseline.parcelId());
      }
      baselines.put(baseline.parcelId(), baseline);
      plots.book().baselineReady(baseline.parcelId());
    }
    var parts =
        new PlotParts(
            context,
            state,
            plots.book(),
            plots.rentals(),
            loaded.locks(),
            loaded.locks().book(),
            plots.locks(),
            plots.store(),
            baselines,
            plots.protocol(),
            plots.archives(),
            new PlotWorld(context));
    var mail = services.require(com.shepherdjerred.thestorm.mail.app.Mail.class);
    var packed = new PackedShops(parts, mail, guard);
    reservePlacements(plots, packed);
    var resetting = new PlotResetting(parts, mail, packed);
    var plotCommands = new PlotCommands(parts, plots.rentals(), packed, resetting);
    server.getPluginManager().registerEvents(packed, context.plugin());
    context
        .scheduler()
        .runOnMainThreadLater(
            java.time.Duration.ofMillis(50),
            () -> {
              var _ =
                  resetting
                      .reconcile()
                      .whenCompleteAsync(
                          (result, failure) -> {
                            if (failure != null) {
                              context
                                  .logger()
                                  .error(
                                      "Startup plot recovery failed; pending journals remain protected",
                                      failure);
                            }
                          },
                          context.scheduler().mainThread());
            });
    services.provide(
        TownDirectory.class,
        new TownDirectory() {
          @Override
          public Optional<NamedTown> named(String name) {
            return state.named(name).map(town -> new NamedTown(town.id(), town.name()));
          }

          @Override
          public Optional<NamedTown> membership(UUID player) {
            return state.townOf(player).map(town -> new NamedTown(town.id(), town.name()));
          }
        });
    services.provide(
        com.shepherdjerred.thestorm.core.protection.ManagedTrades.class,
        location -> {
          var land = guard.land(location);
          if (land instanceof Land.WorkLand) return false;
          return !(land.underlyingLand() instanceof Land.ParcelLand(var parcel))
              || parcel.phase() == ProtectedParcel.Phase.ACTIVE;
        });
    var kinds = new BlockKinds();
    var placers = new Placers(new NamespacedKey(plugin, "placed_by"));
    var guestBuilds = new GuestBuilds(new NamespacedKey(plugin, "guest_placed"));
    var access = new LockAccess(state, lockFriends, context.time());
    var locks =
        new LockGuard(
            new LockGuard.Parts(
                loaded.locks().book(),
                access,
                kinds,
                notices,
                state,
                sealed,
                new Redstone(guard, kinds),
                placers));
    var runtime =
        new TownCommands.Services(context.scheduler(), context.logger(), context.analytics());
    var memberCommands = new MemberCommands(members, towns, names, runtime);
    var borders = new ClaimBorderView(context, state);
    var campLife =
        new CampLife(
            new CampLife.Parts(
                context, towns, state, config.camps(), sealed, config.claims().worlds(), borders));
    campLife.start();
    var alerting = new LockListener.Alerting(server, context.time());
    var workshop =
        new LockWorkshop(
            new LockEdits(context, loaded.locks(), state, locks),
            new LockWorkshop.Parts(loaded.locks(), locks, state, names));
    var lockListener =
        new LockListener(
            locks,
            loaded.locks(),
            new LockListener.PlacementTools(
                placers,
                context.random(),
                context.scheduler(),
                services.require(Wallets.class),
                context.logger()),
            alerting);
    var drops = new Drops(new NamespacedKey(plugin, "death_drop"));
    var spawnComfort = new SpawnComfort(state, sealed, loaded.spawnSites());
    var areaModes = new AreaMessageModes(new NamespacedKey(plugin, "area_messages"));
    areaModes.bind(context);
    var spawnChunks =
        new SpawnChunkKeeper(
            new SpawnChunkKeeper.Parts(
                server,
                services.require(ChunkTickets.class),
                context.scheduler(),
                context.logger()));
    List<Listener> listeners =
        List.of(
            new SpawnRegions(server, state, config),
            spawnChunks,
            new BlockListener(guard, kinds, guestBuilds, services),
            new GuestBuildCleanup(guestBuilds),
            new InteractListener(guard, kinds, locks),
            new EntityListener(guard, drops),
            new CombatListener(guard, loaded.pvp()),
            new MovementListener(
                guard,
                kinds,
                services.require(com.shepherdjerred.thestorm.core.players.VisitPass.class)),
            new PortalClearance(towns.land()::portalReserved),
            new WorldListener(guard, kinds, placers, drops),
            new ParcelInventoryListener(guard),
            new FireListener(guard, kinds),
            new MobListener(
                guard, kinds, new Neighbourhood(state, state), config.grief().raidRadiusChunks()),
            new WitherListener(state, culprits, config.grief().witherBufferChunks(), server),
            new ContactListener(guard, server, drops),
            new ArrivalListener(guard, server, spawnChunks),
            new SpawnListener(guard),
            spawnComfort,
            new AreaNotices(
                new AreaNotices.Parts(
                    state,
                    loaded.spawnSites(),
                    sealed,
                    areaModes,
                    context.time(),
                    context.hud().actionBars())),
            workshop,
            lockListener,
            new RedstoneLockListener(locks, alerting, context.logger()),
            new LockHeld(lockListener),
            new LockSettingsListener(loaded.locks(), lockFriends, context.scheduler(), workshop),
            new JoinListener(towns, levels, memberCommands, campLife),
            campLife,
            borders,
            new AutoClaimListener(
                new AutoClaimListener.Parts(
                    towns,
                    state,
                    config.claims().autoClaim(),
                    sealed,
                    config.claims().worlds(),
                    runtime,
                    borders)));
    for (var listener : listeners) {
      server.getPluginManager().registerEvents(listener, plugin);
    }
    spawnChunks.start();
    spawnComfort.refreshOnline(server);
    var grants =
        new StaffGrantCommands(
            new StaffGrantService(loaded.settling(), config.camps()), towns, runtime);
    var townCommands =
        new TownCommands(
            towns,
            state,
            new TownCommands.Parts(
                memberCommands,
                new TreasuryCommands(
                    towns, treasury, services.require(MoneyFormatter.class), context.logger()),
                treasury,
                levels,
                runtime,
                config.claims().autoClaim(),
                borders,
                new TownAdminCommands(
                    members, towns, new TownAdminCommands.Parts(names, runtime, grants)),
                new GuestCommands(towns, names, runtime),
                new VisitorView(state, locks, access, new VisitorView.Markers(drops, guestBuilds)),
                services.require(com.shepherdjerred.thestorm.towns.app.OutpostStore.class)));
    TownsPermissions.register(plugin.getServer().getPluginManager());
    var lockCommands =
        new LockCommands(
            loaded.locks(),
            locks,
            services.require(Wallets.class),
            new LockCommands.Parts(guard, kinds, placers, names, runtime, lockFriends, workshop));
    var settingsMenus =
        new TownSettingsMenus(
            context,
            state,
            names,
            new TownSettingsMenus.Actions(townCommands, lockCommands, plotCommands));
    var pvpCommands = new PvpCommands(loaded.pvp(), runtime);
    var regionCommands = new RegionCommands(state);
    var areaMessageCommands = new AreaMessageCommands(areaModes);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> {
              townCommands.register(context.commands(event.registrar()), settingsMenus);
              new CampCommands(
                      new CampCommands.Parts(
                          towns,
                          state,
                          members,
                          names,
                          runtime,
                          levels,
                          config.camps(),
                          config.claims().limits(),
                          context.time(),
                          campLife,
                          grants))
                  .register(context.commands(event.registrar()));
              lockCommands.register(context.commands(event.registrar()));
              pvpCommands.register(context.commands(event.registrar()));
              regionCommands.register(context.commands(event.registrar()));
              areaMessageCommands.register(context.commands(event.registrar()));
              plotCommands.register(context.commands(event.registrar()));
            });
    return new Installed(
        new PaperProtection(
            server,
            guard,
            new PaperProtection.Ports(locks, new GuestBreaks(server, guard, guestBuilds)),
            new PaperProtection.Rendering(kinds, notices)),
        new PaperSettledLand(state),
        towns.milestones(),
        spawnChunks::close);
  }

  /**
   * Every world {@code towns.yml} names must be loaded: a misspelt world would leave its claims or
   * regions silently unprotected.
   */
  public static void requireWorlds(Server server, TownsConfig config, ParcelsConfig parcels) {
    var named = new TreeSet<String>(config.claims().worlds());
    config
        .regions()
        .forEach(region -> region.areas().all().forEach(area -> named.add(area.world())));
    parcels.parcels().forEach(parcel -> named.add(parcel.area().world()));
    var missing = named.stream().filter(world -> server.getWorld(world) == null).toList();
    if (!missing.isEmpty()) {
      throw new IllegalStateException(
          "towns.yml or parcels.yml names worlds the server has not loaded: "
              + String.join(", ", missing));
    }
  }

  public static void requireWorlds(Server server, TownsConfig config) {
    requireWorlds(server, config, new ParcelsConfig(List.of()));
  }

  /**
   * Tells a player, if online, how many of their locks the town or camp they just joined may now
   * open. Says nothing when none are shared. Main thread, once the join is saved.
   */
  private static MembershipService.Joins sharedLocksNotice(
      Server server, TownsState state, LockService locks) {
    return (town, player, inviter) -> {
      var online = server.getPlayer(player);
      if (online == null) {
        return;
      }
      var joined =
          state
              .named(town)
              .orElseThrow(() -> new IllegalStateException("a saved join names no town: " + town));
      JoinShareNotice.text(locks.book().sharedWithTown(player, joined.id()), joined.isCamp())
          .ifPresent(text -> online.sendMessage(Notices.info(Notices.LOCKS, text)));
    };
  }

  private static void onTrackPurchased(
      Server server, TownService towns, TownsConfig config, TrackSignals.Grant grant) {
    if (grant.track() != Track.GOVERNOR) {
      return;
    }
    var holding = towns.settling().state().townOf(grant.player());
    if (holding.isEmpty() || !holding.get().owner().equals(grant.player())) {
      return;
    }
    if (!holding.get().isCamp()) {
      towns.recordGovernorLevel(grant.player(), grant.level());
      return;
    }
    var online = server.getPlayer(grant.player());
    if (online == null) {
      return;
    }
    var townLimit = config.claims().limits().forLevel(grant.level());
    online.sendMessage(
        Notices.info(TownsCopy.campGovernorUnlockHint(config.camps().chunks(), townLimit)));
  }

  private static void reservePlacements(Plots plots, PackedShops packed) {
    for (var recovery : plots.unfinished()) {
      if (recovery.state() == PlotRecovery.State.PLACING
          || recovery.state() == PlotRecovery.State.ROLLING_BACK) {
        packed.reserve(recovery.id(), recovery.destination().orElseThrow());
      }
    }
  }
}
