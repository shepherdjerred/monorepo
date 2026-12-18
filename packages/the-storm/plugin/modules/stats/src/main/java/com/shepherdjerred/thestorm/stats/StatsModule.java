package com.shepherdjerred.thestorm.stats;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.TravelIntents;
import com.shepherdjerred.thestorm.stats.adapter.db.JooqStatsStore;
import com.shepherdjerred.thestorm.stats.adapter.db.StaffEvidenceExporter;
import com.shepherdjerred.thestorm.stats.adapter.db.StaffStandingExporter;
import com.shepherdjerred.thestorm.stats.adapter.files.VanillaPlayerDataReader;
import com.shepherdjerred.thestorm.stats.adapter.grim.ConnectionFunnelListener;
import com.shepherdjerred.thestorm.stats.adapter.grim.MoveAnomalyListener;
import com.shepherdjerred.thestorm.stats.adapter.http.HttpLiveMapPresencePublisher;
import com.shepherdjerred.thestorm.stats.adapter.http.HttpStatsTransport;
import com.shepherdjerred.thestorm.stats.adapter.http.MetricsServer;
import com.shepherdjerred.thestorm.stats.adapter.http.MojangSkinResolver;
import com.shepherdjerred.thestorm.stats.adapter.http.StatsEndpoint;
import com.shepherdjerred.thestorm.stats.adapter.network.LiveMapPresence;
import com.shepherdjerred.thestorm.stats.adapter.paper.KickCounter;
import com.shepherdjerred.thestorm.stats.adapter.paper.KickEvidenceTracker;
import com.shepherdjerred.thestorm.stats.adapter.paper.KickExemptionListener;
import com.shepherdjerred.thestorm.stats.adapter.paper.LiveMapPrivacy;
import com.shepherdjerred.thestorm.stats.adapter.paper.MetricsSampler;
import com.shepherdjerred.thestorm.stats.adapter.paper.MiningSignals;
import com.shepherdjerred.thestorm.stats.adapter.paper.PaperFirstPlayedRead;
import com.shepherdjerred.thestorm.stats.adapter.paper.PlayerStateReader;
import com.shepherdjerred.thestorm.stats.adapter.paper.ServerHealthSampler;
import com.shepherdjerred.thestorm.stats.adapter.paper.SpawnDepartureTracker;
import com.shepherdjerred.thestorm.stats.adapter.paper.StatsCombatListener;
import com.shepherdjerred.thestorm.stats.adapter.paper.StatsCommand;
import com.shepherdjerred.thestorm.stats.adapter.paper.StatsPaperPorts;
import com.shepherdjerred.thestorm.stats.adapter.paper.StatsSampler;
import com.shepherdjerred.thestorm.stats.adapter.paper.StatsSessionListener;
import com.shepherdjerred.thestorm.stats.adapter.paper.StatsSignalListener;
import com.shepherdjerred.thestorm.stats.adapter.paper.WorldChangeListener;
import com.shepherdjerred.thestorm.stats.app.DenialWindows;
import com.shepherdjerred.thestorm.stats.app.PingHistogram;
import com.shepherdjerred.thestorm.stats.app.PlayerSnapshotAssembler;
import com.shepherdjerred.thestorm.stats.app.PrometheusText;
import com.shepherdjerred.thestorm.stats.app.SkinBackfill;
import com.shepherdjerred.thestorm.stats.app.StatsBackfillCoordinator;
import com.shepherdjerred.thestorm.stats.app.StatsConfig;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.app.StatsTransport;
import com.shepherdjerred.thestorm.stats.domain.ConnectionFunnel;
import com.shepherdjerred.thestorm.stats.domain.GeoIpDatabase;
import com.shepherdjerred.thestorm.stats.domain.KickExemptionConfig;
import com.shepherdjerred.thestorm.stats.domain.KickExemptions;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.net.InetSocketAddress;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import org.bukkit.entity.Player;
import org.bukkit.event.HandlerList;
import org.jspecify.annotations.Nullable;

/**
 * Plan-style player and gameplay analytics module: tracks human sessions, world/mode intervals,
 * survival combat, connection bounces, live gameplay signals, server health, domain snapshots, and
 * progression snapshots; serves {@code /stats} in-game; and asynchronously exports durable batches
 * to {@code storm-stats} when configured.
 */
public final class StatsModule implements StormModule {

  private static final UUID SYSTEM_ACTOR = new UUID(0L, 0L);
  private static final Duration LIVEMAP_PRESENCE_PERIOD = Duration.ofSeconds(30);
  private static final Duration HEALTH_INTERVAL = Duration.ofMinutes(1);
  private static final Duration DOMAIN_INTERVAL = Duration.ofMinutes(5);
  private static final Duration BACKFILL_STARTUP_DELAY = Duration.ofSeconds(30);
  private static final Duration BACKFILL_INTERVAL = Duration.ofHours(6);
  private static final Duration DEPARTURE_CHECK_INTERVAL = Duration.ofSeconds(5);
  private static final Duration METRICS_INTERVAL = Duration.ofSeconds(15);
  private static final Duration DENIAL_WINDOW = Duration.ofMinutes(5);

  private final Function<String, Optional<String>> environment;
  private final Supplier<GeoIpDatabase> geoIpSupplier;
  private @Nullable StatsService activeService;
  private @Nullable LiveMapPrivacy activePrivacy;
  private @Nullable Running running;

  public StatsModule() {
    this(name -> Optional.ofNullable(System.getenv(name)), GeoIpDatabase::bundled);
  }

  public StatsModule(Function<String, Optional<String>> environment) {
    this(environment, GeoIpDatabase::bundled);
  }

  public StatsModule(
      Function<String, Optional<String>> environment, Supplier<GeoIpDatabase> geoIpSupplier) {
    this.environment = Objects.requireNonNull(environment, "environment");
    this.geoIpSupplier = Objects.requireNonNull(geoIpSupplier, "geoIpSupplier");
  }

  @Override
  public String id() {
    return "stats";
  }

  public boolean ready() {
    return running != null;
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("stats.yml", StatsConfig.class);
    var kickLimits = context.loadConfig("kicks.yml", KickExemptionConfig.class);
    var endpoint = StatsEndpoint.resolve(config, environment);

    context.database().migrate(id(), StatsModule.class.getClassLoader());
    var store = new JooqStatsStore(context.database());
    var privacy = new LiveMapPrivacy(context, store);
    activePrivacy = privacy;
    StatsTransport transport = endpoint.map(HttpStatsTransport::new).orElse(null);

    var service =
        new StatsService(
            new StatsService.Dependencies(config, store, transport, exportGate(context)),
            new StatsService.Clocks(context.time(), () -> randomUuid(context), context.logger()));

    context.services().provide(StatsService.class, service);
    context
        .services()
        .require(PlayerResetRegistry.class)
        .register(
            id(),
            player ->
                service
                    .resetPlayer(player)
                    .thenRun(
                        () -> context.scheduler().runOnMainThread(() -> privacy.reset(player))));
    activeService = service;

    var _ =
        service
            .recoverInterrupted()
            .whenComplete((recovered, failure) -> {
              if (failure != null) {
                context.logger().error("Could not recover interrupted stats sessions", failure);
              } else if (recovered > 0) {
                context.logger().info("Recovered {} interrupted stats sessions", recovered);
              }
            });

    var server = context.plugin().getServer();
    var command =
        new StatsCommand(
            new StatsCommand.Dependencies(server, config, store),
            context.scheduler().mainThread(),
            context.logger());
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> command.register(context.commands(event.registrar())));

    var metricsBind = MetricsServer.bindAddress(environment);
    var bootstrap =
        new Bootstrap(context, config, kickLimits, endpoint, service, privacy, metricsBind);
    var _ =
        context
            .compute()
            .submit(geoIpSupplier)
            .whenCompleteAsync(
                (geoIp, failure) -> completePaperStartup(bootstrap, geoIp, failure),
                context.scheduler().mainThread());
  }

  @Override
  public void disable() {
    var current = running;
    running = null;
    var service = activeService;
    activeService = null;
    var privacy = activePrivacy;
    activePrivacy = null;
    if (privacy != null) privacy.cancel();
    if (current != null) {
      current.backfill().stop();
      current.samplerTask().cancel();
      current.departures().stop().run();
      current.telemetry().stop().run();
      current.healthTask().cancel();
      current.domainTask().cancel();
      current.backfillTask().cancel();
      current.staffExportTask().cancel();
      current.miningTask().cancel();
      current.mining().flush();
      current.flushTask().cancel();
      current.presenceTask().cancel();
      current.presenceClose().run();
      current.skinResolverClose().run();
      current.signalListener().close();
      current.afkUnsubscribe().run();
      current.funnelUnsubscribe().run();
      HandlerList.unregisterAll(current.sessionListener());
      HandlerList.unregisterAll(current.combatListener());
      HandlerList.unregisterAll(current.signalListener());
      HandlerList.unregisterAll(current.mining());
    }
    if (service != null) {
      service.close();
    }
  }

  private void completePaperStartup(
      Bootstrap bootstrap, @Nullable GeoIpDatabase geoIp, @Nullable Throwable failure) {
    if (activeService != bootstrap.service()) {
      return;
    }
    var context = bootstrap.context();
    if (failure != null || geoIp == null) {
      context
          .logger()
          .error(
              "Stats module failed to load bundled GeoIP database; stopping the server", failure);
      disable();
      context.plugin().getServer().shutdown();
      return;
    }
    running = installPaperRuntime(bootstrap, geoIp);
  }

  private static Running installPaperRuntime(Bootstrap bootstrap, GeoIpDatabase geoIp) {
    var context = bootstrap.context();
    var config = bootstrap.config();
    var service = bootstrap.service();
    var server = context.plugin().getServer();
    var ports = StatsPaperPorts.discover(context.services());
    var stateReader = new PlayerStateReader(server, ports, context.time(), geoIp);
    var vanillaReader =
        new VanillaPlayerDataReader(resolveWorldDir(context), context.compute(), context.logger());
    var assembler =
        new PlayerSnapshotAssembler(
            ports.analytics(),
            service.store(),
            new PlayerSnapshotAssembler.SavedPlayerSources(
                vanillaReader, new PaperFirstPlayedRead(server, context.compute())),
            context.logger());
    var signalListener = new StatsSignalListener(server, service, ports, context.logger());
    signalListener.subscribeAll();
    var healthSampler = new ServerHealthSampler(server, ports, signalListener::activeRwfMatches);
    var sampler =
        new StatsSampler(
            new StatsSampler.Context(server, service, ports, stateReader, assembler, healthSampler),
            context.time(),
            context.logger());
    var presence = startLiveMapPresence(bootstrap);
    var skinResolver = new MojangSkinResolver(MojangSkinResolver.SESSION_SERVER);
    var skinBackfill =
        new SkinBackfill(
            new SkinBackfill.Dependencies(
                service.store(), skinResolver, SkinBackfill.Limits.DEFAULT),
            context.time(),
            context.logger());
    var backfill =
        new StatsBackfillCoordinator(
            new StatsBackfillCoordinator.Dependencies(
                service,
                ports.analytics(),
                assembler,
                vanillaReader,
                skinBackfill,
                () ->
                    server.getOnlinePlayers().stream()
                        .map(Player::getUniqueId)
                        .collect(Collectors.toUnmodifiableSet())),
            context.time(),
            context.logger());
    boolean packetFunnelEnabled = server.getPluginManager().isPluginEnabled("GrimAC");
    var kickEvidence = new KickEvidenceTracker(context.time());
    var kickExemptions =
        new KickExemptionListener(
            new KickExemptions(bootstrap.kickLimits()),
            kickEvidence,
            context.time(),
            new KickExemptionListener.Sinks(
                context.services().require(GameMetrics.class), context.logger()));
    var sessionListener =
        new StatsSessionListener(
            service,
            stateReader,
            new StatsSessionListener.Hooks(
                sampler::prepareQuitSnapshot,
                presence.publish(),
                context.logger(),
                !packetFunnelEnabled,
                kickEvidence));
    var combatListener = new StatsCombatListener(service, stateReader);
    var mining =
        new MiningSignals(
            new MiningSignals.Dependencies(
                context.database(),
                stateReader,
                context.time(),
                () -> randomUuid(context),
                context.logger()));
    server.getPluginManager().registerEvents(kickEvidence, context.plugin());
    server.getPluginManager().registerEvents(kickExemptions, context.plugin());
    server.getPluginManager().registerEvents(sessionListener, context.plugin());
    server.getPluginManager().registerEvents(combatListener, context.plugin());
    server.getPluginManager().registerEvents(signalListener, context.plugin());
    server.getPluginManager().registerEvents(mining, context.plugin());

    Runnable afkUnsubscribe =
        ports
            .activityFeed()
            .map(feed -> feed.observe((playerUuid, active) -> service.syncAfk(playerUuid, !active)))
            .orElse(() -> {});
    Runnable connectionFunnel =
        packetFunnelEnabled
            ? ConnectionFunnelListener.register(
                new ConnectionFunnel(context.time()), service, context.logger())
            : () -> {};
    Runnable moveDiagnostic =
        packetFunnelEnabled
            ? MoveAnomalyListener.register(
                kickEvidence::fingerprint, kickEvidence::recordMoveAnomaly, context.logger())
            : () -> {};
    Runnable funnelUnsubscribe =
        () -> {
          connectionFunnel.run();
          moveDiagnostic.run();
          HandlerList.unregisterAll(kickEvidence);
          HandlerList.unregisterAll(kickExemptions);
        };

    for (var online : server.getOnlinePlayers()) {
      if (Humans.isHuman(online)) {
        service.playerJoined(stateReader.joinInput(online, null));
      }
    }
    presence.publish().accept(null);

    var snapshotPeriod = Duration.ofSeconds(config.snapshotIntervalSeconds());
    var samplerTask =
        context.scheduler().repeatOnMainThread(snapshotPeriod, snapshotPeriod, sampler::sample);
    var healthTask =
        context
            .scheduler()
            .repeatOnMainThread(HEALTH_INTERVAL, HEALTH_INTERVAL, healthSampler::sample);
    var domainTask =
        context
            .scheduler()
            .repeatOnMainThread(
                DOMAIN_INTERVAL,
                DOMAIN_INTERVAL,
                () -> {
                  var _ = backfill.sampleDomainSnapshots();
                });
    var backfillTask =
        context
            .scheduler()
            .repeatOnMainThread(
                BACKFILL_STARTUP_DELAY,
                BACKFILL_INTERVAL,
                () -> {
                  var _ = backfill.runBackfill();
                });
    var flushTask = scheduleFlushTask(bootstrap);
    var miningTask =
        context
            .scheduler()
            .repeatOnMainThread(Duration.ofSeconds(10), Duration.ofSeconds(10), mining::flush);
    var staffExporter =
        new StaffEvidenceExporter(
            context.database(),
            new StaffEvidenceExporter.Sources(
                context
                    .services()
                    .find(com.shepherdjerred.thestorm.core.safety.ContentSafety.class)
                    .isPresent(),
                context
                    .services()
                    .find(com.shepherdjerred.thestorm.chat.app.ChatService.class)
                    .isPresent(),
                context
                    .services()
                    .find(com.shepherdjerred.thestorm.essentials.app.ModerationService.class)
                    .isPresent()));
    var standingExporter =
        new StaffStandingExporter(
            new StaffStandingExporter.Dependencies(
                context.database(),
                context
                    .services()
                    .find(com.shepherdjerred.thestorm.essentials.app.ModerationService.class),
                context.services().find(com.shepherdjerred.thestorm.chat.app.ChatService.class),
                context.time(),
                () -> randomUuid(context)));
    var staffExportTask =
        context
            .scheduler()
            .repeatOnMainThread(
                Duration.ofSeconds(30),
                Duration.ofSeconds(10),
                () -> {
                  var _ =
                      service
                          .supportsStaffEvidence()
                          .thenCombine(
                              service.supportsStaffStanding(),
                              (evidence, standing) -> new boolean[] {evidence, standing})
                          .thenCompose(supported -> {
                            if (!supported[0]) return CompletableFuture.completedFuture(0);
                            return staffExporter
                                .copyPage(supported[1])
                                .thenCompose(copied ->
                                    supported[1]
                                        ? standingExporter.copyPage()
                                        : CompletableFuture.completedFuture(copied));
                          })
                          .exceptionally(failure -> {
                            context.logger().error("Could not export staff evidence", failure);
                            return 0;
                          });
                });
    var departures = startSpawnDepartures(context, ports, stateReader, service);
    var telemetry = startTelemetry(bootstrap, healthSampler);
    return new Running(
        sessionListener,
        combatListener,
        signalListener,
        mining,
        backfill,
        afkUnsubscribe,
        funnelUnsubscribe,
        samplerTask,
        healthTask,
        domainTask,
        backfillTask,
        staffExportTask,
        miningTask,
        flushTask,
        presence.task(),
        presence.close(),
        departures,
        telemetry,
        skinResolver::close);
  }

  /**
   * Gameplay telemetry: world changes and kicks as they happen; a health and ping sample every
   * {@link #METRICS_INTERVAL}; the protection refusals other modules count, sent to storm-stats
   * once per {@link #DENIAL_WINDOW}; and, when {@link MetricsServer#BIND_ENV} is set, the
   * Prometheus endpoint that reads them all.
   */
  private static TelemetryHandle startTelemetry(
      Bootstrap bootstrap, ServerHealthSampler healthSampler) {
    var context = bootstrap.context();
    var service = bootstrap.service();
    var server = context.plugin().getServer();
    var metrics = context.services().require(GameMetrics.class);
    var denials = context.services().require(ProtectionDenials.class);
    var worldChanges =
        new WorldChangeListener(
            new WorldChangeListener.Sinks(
                service,
                context.analytics(),
                metrics,
                context.services().require(TravelIntents.class),
                context.logger()));
    var kicks = new KickCounter(metrics);
    server.getPluginManager().registerEvents(worldChanges, context.plugin());
    server.getPluginManager().registerEvents(kicks, context.plugin());

    var pings = new PingHistogram();
    var sampler = new MetricsSampler(server, healthSampler, context.time(), pings);
    sampler.sample();
    var sampleTask =
        context.scheduler().repeatOnMainThread(METRICS_INTERVAL, METRICS_INTERVAL, sampler::sample);
    var windows = new DenialWindows(context.time().instant());
    var denialTask =
        context
            .scheduler()
            .repeatOnMainThread(
                DENIAL_WINDOW,
                DENIAL_WINDOW,
                () -> {
                  var now = context.time().instant();
                  var eventId = service.nextId();
                  windows
                      .close(now, denials.totals(), eventId)
                      .ifPresent(event -> service.recordEvent(eventId, now, event));
                });
    var endpoint =
        bootstrap
            .metricsBind()
            .map(address -> {
              var started =
                  MetricsServer.start(
                      address,
                      PrometheusText.CONTENT_TYPE,
                      () ->
                          PrometheusText.render(
                              new PrometheusText.Sources(
                                  sampler.latest(), pings.snapshot(), metrics),
                              context.time().instant()));
              context.logger().info("Prometheus metrics served on {}", address);
              return started;
            });
    return new TelemetryHandle(() -> {
      endpoint.ifPresent(MetricsServer::close);
      sampleTask.cancel();
      denialTask.cancel();
      HandlerList.unregisterAll(worldChanges);
      HandlerList.unregisterAll(kicks);
    });
  }

  /**
   * Tracks Spawn Town departures when the towns module publishes Spawn Town. Without it, no
   * departure is observed and snapshots carry a null {@code journey}, which the ingest contract
   * reads as "not tracked".
   */
  private static DeparturesHandle startSpawnDepartures(
      ModuleContext context,
      StatsPaperPorts ports,
      PlayerStateReader stateReader,
      StatsService service) {
    if (ports.spawnTown().isEmpty()) {
      context
          .logger()
          .warn("Spawn Town is not published (towns module disabled); not tracking departures");
      return new DeparturesHandle(() -> {});
    }
    var server = context.plugin().getServer();
    var tracker =
        new SpawnDepartureTracker(
            new SpawnDepartureTracker.Dependencies(
                server,
                ports.spawnTown().orElseThrow(),
                stateReader,
                service.store(),
                context.scheduler().mainThread(),
                context.logger()));
    server.getPluginManager().registerEvents(tracker, context.plugin());
    tracker.trackOnline();
    var task =
        context
            .scheduler()
            .repeatOnMainThread(DEPARTURE_CHECK_INTERVAL, DEPARTURE_CHECK_INTERVAL, tracker::check);
    return new DeparturesHandle(() -> {
      task.cancel();
      HandlerList.unregisterAll(tracker);
    });
  }

  private static LiveMapPresenceHandle startLiveMapPresence(Bootstrap bootstrap) {
    if (bootstrap.endpoint().isEmpty()) {
      return new LiveMapPresenceHandle(ignored -> {}, () -> {}, () -> {});
    }
    var context = bootstrap.context();
    var server = context.plugin().getServer();
    var endpoint = bootstrap.endpoint().orElseThrow();
    var publisher = new HttpLiveMapPresencePublisher(endpoint, context.logger());
    Consumer<@Nullable UUID> publish =
        excludeUuid -> {
          var payload =
              LiveMapPresence.snapshot(
                  server.getOnlinePlayers(),
                  endpoint.bearerToken(),
                  context.time().instant(),
                  player -> !player.equals(excludeUuid) && bootstrap.privacy().visible(player));
          var _ = publisher.publish(payload);
        };
    bootstrap.privacy().onChange(() -> publish.accept(null));
    var task =
        context
            .scheduler()
            .repeatOnMainThread(
                LIVEMAP_PRESENCE_PERIOD, LIVEMAP_PRESENCE_PERIOD, () -> publish.accept(null));
    return new LiveMapPresenceHandle(publish, task, publisher::close);
  }

  private static Path resolveWorldDir(ModuleContext context) {
    var server = context.plugin().getServer();
    var level = tryResolve(() -> server.getLevelDirectory());
    if (level != null) {
      return level;
    }
    var worldFolder =
        tryResolve(() -> {
          var worlds = server.getWorlds();
          return worlds.isEmpty() ? null : worlds.getFirst().getWorldFolder().toPath();
        });
    if (worldFolder != null) {
      return worldFolder;
    }
    var container = tryResolve(() -> server.getWorldContainer().toPath().resolve("world"));
    return container != null ? container : context.dataDirectory().resolve("world");
  }

  private static @Nullable Path tryResolve(Supplier<@Nullable Path> resolver) {
    try {
      return resolver.get();
    } catch (RuntimeException ignored) {
      return null;
    }
  }

  private static Cancellable scheduleFlushTask(Bootstrap bootstrap) {
    var context = bootstrap.context();
    var config = bootstrap.config();
    if (bootstrap.endpoint().isEmpty()) {
      context
          .logger()
          .info(
              "Stats ingest env ({} / {}) unset; recording local summaries only",
              config.ingestUrlEnv(),
              config.ingestTokenEnv());
      return () -> {};
    }
    var flushPeriod = Duration.ofSeconds(config.flushIntervalSeconds());
    var task =
        context
            .scheduler()
            .repeatOnMainThread(
                flushPeriod,
                flushPeriod,
                () -> {
                  var _ = bootstrap.service().flush();
                });
    context
        .logger()
        .info("Stats export enabled toward {}", bootstrap.endpoint().orElseThrow().ingestUri());
    return task;
  }

  private static Supplier<CompletableFuture<Boolean>> exportGate(ModuleContext context) {
    var gameplay = context.services().find(ManagedGameplay.class);
    if (gameplay.isEmpty()) {
      return () -> CompletableFuture.completedFuture(true);
    }
    var managed = gameplay.orElseThrow();
    return () ->
        managed.enabledOrDefault(
            ManagedGameplay.STATS_EXPORT,
            SYSTEM_ACTOR,
            true,
            failure ->
                context
                    .logger()
                    .warn(
                        "Flag provider unavailable for {}; retaining default true",
                        ManagedGameplay.STATS_EXPORT));
  }

  private static UUID randomUuid(ModuleContext context) {
    var rng = context.random();
    long msb = (rng.nextLong() & ~0xf000L) | 0x4000L;
    long lsb = (rng.nextLong() & 0x3fffffffffffffffL) | 0x8000000000000000L;
    if ((msb >>> 32) == 0L) {
      msb |= 0x0000000100000000L;
    }
    return new UUID(msb, lsb);
  }

  private record Bootstrap(
      ModuleContext context,
      StatsConfig config,
      KickExemptionConfig kickLimits,
      Optional<StatsEndpoint> endpoint,
      StatsService service,
      LiveMapPrivacy privacy,
      Optional<InetSocketAddress> metricsBind) {}

  private record DeparturesHandle(Runnable stop) {}

  private record TelemetryHandle(Runnable stop) {}

  private record LiveMapPresenceHandle(
      Consumer<@Nullable UUID> publish, Cancellable task, Runnable close) {}

  private record Running(
      StatsSessionListener sessionListener,
      StatsCombatListener combatListener,
      StatsSignalListener signalListener,
      MiningSignals mining,
      StatsBackfillCoordinator backfill,
      Runnable afkUnsubscribe,
      Runnable funnelUnsubscribe,
      Cancellable samplerTask,
      Cancellable healthTask,
      Cancellable domainTask,
      Cancellable backfillTask,
      Cancellable staffExportTask,
      Cancellable miningTask,
      Cancellable flushTask,
      Cancellable presenceTask,
      Runnable presenceClose,
      DeparturesHandle departures,
      TelemetryHandle telemetry,
      Runnable skinResolverClose) {}
}
