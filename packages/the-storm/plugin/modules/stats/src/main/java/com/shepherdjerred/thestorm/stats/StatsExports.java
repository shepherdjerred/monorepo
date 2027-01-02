package com.shepherdjerred.thestorm.stats;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.economy.app.EconomyStatsRead;
import com.shepherdjerred.thestorm.reset.app.PendingResets;
import com.shepherdjerred.thestorm.skills.app.SkillStatsRead;
import com.shepherdjerred.thestorm.stats.adapter.db.DuelExporter;
import com.shepherdjerred.thestorm.stats.adapter.db.InsightsExporter;
import com.shepherdjerred.thestorm.stats.adapter.db.StaffEvidenceExporter;
import com.shepherdjerred.thestorm.stats.adapter.db.StaffStandingExporter;
import com.shepherdjerred.thestorm.stats.adapter.paper.ServerRecipes;
import com.shepherdjerred.thestorm.stats.adapter.paper.WorldActivityCounts;
import com.shepherdjerred.thestorm.stats.app.InsightsWire;
import com.shepherdjerred.thestorm.stats.app.NameFallbacks;
import com.shepherdjerred.thestorm.stats.app.StatsAnalyticsPorts;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.app.StatsTransport;
import com.shepherdjerred.thestorm.stats.app.VanillaPlayerData;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream;
import com.shepherdjerred.thestorm.stats.app.details.MiningAndShopDetails;
import com.shepherdjerred.thestorm.stats.app.details.RecipeDetails;
import com.shepherdjerred.thestorm.stats.app.details.RwfKillDetails;
import com.shepherdjerred.thestorm.stats.app.details.SeasonalDetails;
import com.shepherdjerred.thestorm.stats.app.details.SkillDetails;
import com.shepherdjerred.thestorm.stats.app.details.TownDetails;
import com.shepherdjerred.thestorm.stats.app.details.TownVisitDetails;
import com.shepherdjerred.thestorm.towns.app.TownClaimLimits;
import com.shepherdjerred.thestorm.towns.app.TownVisitsRead;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;
import java.util.stream.Stream;

/** Owns the journal exports, gameplay counts and action subscription for one module lifetime. */
final class StatsExports implements AutoCloseable {
  private final ModuleContext context;
  private final StatsService service;
  private final Supplier<UUID> ids;
  private final InsightsExporter exporter;
  private final java.util.Optional<DuelExporter> duels;
  private final Cancellable staffTask;
  private final Runnable unsubscribe;
  private final GameCounterExport counters;
  private final Runnable worldActivity;
  private final DetailsExport details;
  private volatile boolean stopped;
  private volatile boolean insightsSupported;

  /** What the exports read from: other modules' ports and the server's saved player files. */
  record Reads(StatsAnalyticsPorts analytics, VanillaPlayerData saved) {}

  StatsExports(ModuleContext context, StatsService service, Supplier<UUID> ids, Reads reads) {
    var ports = reads.analytics();
    this.context = context;
    this.service = service;
    this.ids = ids;
    exporter =
        new InsightsExporter(
            context.database(),
            new InsightsExporter.Sources(
                context.services().find(Friends.class).isPresent(),
                context
                    .services()
                    .find(com.shepherdjerred.thestorm.chat.app.ChatService.class)
                    .isPresent(),
                ports.shopStats().isPresent()));
    duels =
        context
            .services()
            .find(com.shepherdjerred.thestorm.arena.app.DuelResults.class)
            .map(results -> new DuelExporter(context.database(), results));
    staffTask = scheduleStaffExport();
    unsubscribe = context.analytics().observeInteractions(this::recordFeatureAction);
    counters = new GameCounterExport(context, service, ids);
    worldActivity = WorldActivityCounts.start(context);
    var miningAndShops =
        new MiningAndShopDetails.Sources(
            reads.saved(),
            context.services().find(PendingResets.class),
            ports.shopStats(),
            service.store()::knownPlayerNames);
    details =
        new DetailsExport(context, service, detailStreams(context, service, ports, miningAndShops));
  }

  private static List<DetailStream<?>> detailStreams(
      ModuleContext context,
      StatsService service,
      StatsAnalyticsPorts ports,
      MiningAndShopDetails.Sources miningAndShops) {
    var towns =
        ports
            .townAnalytics()
            .map(read ->
                new TownDetails(
                        read,
                        () ->
                            NameFallbacks.read(
                                service.store(), ports.nameSources(), context.logger()),
                        claimLimits(context, service))
                    .streams())
            .orElseGet(List::of);
    var kills =
        ports
            .rwfAnalytics()
            .map(read ->
                new RwfKillDetails(read, () -> service.supports(StatsTransport::supportsRwfKills))
                    .streams())
            .orElseGet(List::of);
    var seasonal =
        ports
            .seasonalStats()
            .map(read ->
                new SeasonalDetails(
                        read,
                        () ->
                            NameFallbacks.readNoting(
                                service.store(), ports.nameSources(), context.logger()),
                        () -> service.supports(StatsTransport::supportsSeasonalResults))
                    .streams())
            .orElseGet(List::of);
    var recipes =
        new RecipeDetails(
            CompletableFuture.supplyAsync(
                () -> ServerRecipes.read(context.plugin().getServer()),
                context.scheduler().mainThread()),
            () -> service.supports(StatsTransport::supportsRecipes));
    var visits =
        context
            .services()
            .find(TownVisitsRead.class)
            .map(read ->
                new TownVisitDetails(
                        read, () -> service.supports(StatsTransport::supportsTownVisits))
                    .streams())
            .orElseGet(List::of);
    return Stream.of(
            towns,
            visits,
            new SkillDetails(
                    context.services().find(SkillStatsRead.class),
                    context.services().find(EconomyStatsRead.class))
                .streams(),
            new MiningAndShopDetails(miningAndShops).streams(),
            seasonal,
            kills,
            recipes.streams())
        .<DetailStream<?>>flatMap(List::stream)
        .toList();
  }

  /** Empty until storm-stats says it takes them. One yes is enough, as for the insights. */
  private static Supplier<CompletableFuture<Map<UUID, Integer>>> claimLimits(
      ModuleContext context, StatsService service) {
    var limits = context.services().require(TownClaimLimits.class);
    var supported = new AtomicBoolean();
    return () -> {
      var ready =
          supported.get()
              ? CompletableFuture.completedFuture(true)
              : service.supports(StatsTransport::supportsTownClaimLimits);
      return ready.thenCompose(yes -> {
        if (!yes) return CompletableFuture.completedFuture(Map.of());
        supported.set(true);
        return limits.current();
      });
    };
  }

  // Confirm receiver support once so transient failures do not disable local queueing.
  void sample() {
    if (stopped) return;
    service.negotiateConnectionDiagnostics();
    duels.ifPresent(duel -> {
      var _ =
          duel.copyPage()
              .exceptionally(failure -> {
                context.logger().error("Could not queue public duels", failure);
                return null;
              });
    });
    var id = ids.get();
    var now = context.time().instant();
    var ready =
        insightsSupported
            ? CompletableFuture.completedFuture(true)
            : service.supports(StatsTransport::supportsInsights);
    var _ =
        ready
            .thenCompose(supported -> {
              if (!supported || stopped) return CompletableFuture.completedFuture(null);
              insightsSupported = true;
              return negotiateShopIds()
                  .thenCompose(ignored ->
                      exporter.copyPage(
                          id, now, PlayerVisibility.restored(), PlayerVisibility::hidden));
            })
            .exceptionally(failure -> {
              context.logger().error("Could not export Stats insights", failure);
              return null;
            });
  }

  /** An older storm-stats refuses a trade that names its shop. */
  private CompletableFuture<Void> negotiateShopIds() {
    if (exporter.sendsShopIds()) return CompletableFuture.completedFuture(null);
    return service
        .supports(StatsTransport::supportsTradeShops)
        .thenAccept(supported -> {
          if (supported) exporter.sendShopIds();
        });
  }

  private void recordFeatureAction(UUID player, ProductAnalytics.Action action) {
    if (!insightsSupported || stopped) return;
    var id = ids.get();
    var at = context.time().instant();
    service.recordEvent(
        id,
        at,
        new InsightsWire.FeatureActionEvent(
            "feature_action",
            id.toString(),
            at.toString(),
            new InsightsWire.Interaction(player.toString(), action.feature(), action.action())));
  }

  private Cancellable scheduleStaffExport() {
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
                ids));
    return context
        .scheduler()
        .repeatOnMainThread(
            Duration.ofSeconds(30),
            Duration.ofSeconds(10),
            () -> {
              var _ =
                  service
                      .supports(StatsTransport::supportsStaffEvidence)
                      .thenCombine(
                          service.supports(StatsTransport::supportsStaffStanding),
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
  }

  @Override
  public void close() {
    stopped = true;
    unsubscribe.run();
    staffTask.cancel();
    worldActivity.run();
    counters.close();
    details.close();
  }
}
