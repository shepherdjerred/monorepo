package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.creative.app.CreativeStatsRead;
import com.shepherdjerred.thestorm.mechanics.app.StargateStatsRead;
import com.shepherdjerred.thestorm.rwf.app.store.RwfAnalyticsRead;
import com.shepherdjerred.thestorm.rwfbots.app.RwfBotsAnalyticsRead;
import com.shepherdjerred.thestorm.shops.app.ShopStatsRead;
import com.shepherdjerred.thestorm.stats.domain.CombatClassifier;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import tools.jackson.databind.json.JsonMapper;

/**
 * Coordinates periodic domain snapshot exports (5m) and bounded offline player + RWF match
 * backfills (startup 30s + every 6h) with content-hash deduplication.
 */
public final class StatsBackfillCoordinator {

  public static final int CHUNK_SIZE = 25;
  public static final int RECENT_RWF_MATCHES_LIMIT = 50;
  private static final int MARKET_WINDOW_DAYS = 30;
  private static final int TOP_ITEMS_LIMIT = 50;
  private static final int TOP_MERCHANTS_LIMIT = 25;
  private static final int PLOTS_LIMIT = 200;
  private static final int BOTS_LIMIT = 50;
  private static final JsonMapper JSON = JsonMapper.builder().build();

  private final StatsService service;
  private final StatsAnalyticsPorts ports;
  private final PlayerSnapshotAssembler assembler;
  private final VanillaPlayerData vanillaData;
  private final SkinBackfill skins;
  private final Supplier<Set<UUID>> onlinePlayers;
  private final InstantSource time;
  private final Logger logger;

  private final AtomicBoolean stopped = new AtomicBoolean(false);
  private final AtomicBoolean backfillRunning = new AtomicBoolean(false);
  private final AtomicBoolean rwfMatchesBackfilled = new AtomicBoolean(false);
  private final AtomicReference<@Nullable String> lastDomainHash = new AtomicReference<>();
  private final Map<UUID, String> lastPlayerHashes = new ConcurrentHashMap<>();

  public record Dependencies(
      StatsService service,
      StatsAnalyticsPorts ports,
      PlayerSnapshotAssembler assembler,
      VanillaPlayerData vanillaData,
      SkinBackfill skins,
      Supplier<Set<UUID>> onlinePlayers) {}

  public record BackfillResult(
      int playersEvaluated,
      int playersBuffered,
      int chunksProcessed,
      int rwfMatchesQueued,
      SkinBackfill.Outcome skins) {
    public static final BackfillResult SKIPPED =
        new BackfillResult(0, 0, 0, 0, SkinBackfill.Outcome.NONE);

    BackfillResult withSkins(SkinBackfill.Outcome outcome, int rebuffered) {
      return new BackfillResult(
          playersEvaluated,
          playersBuffered + rebuffered,
          chunksProcessed,
          rwfMatchesQueued,
          outcome);
    }
  }

  public StatsBackfillCoordinator(Dependencies deps, InstantSource time, Logger logger) {
    this.service = deps.service();
    this.ports = deps.ports();
    this.assembler = deps.assembler();
    this.vanillaData = deps.vanillaData();
    this.skins = deps.skins();
    this.onlinePlayers = deps.onlinePlayers();
    this.time = time;
    this.logger = logger;
  }

  public void stop() {
    stopped.set(true);
  }

  /**
   * Samples shop market, creative plots, stargate networks, RWF bots, and RWF maps off-thread.
   * Skips buffering if content hash matches the previous sample.
   */
  public CompletableFuture<Boolean> sampleDomainSnapshots() {
    if (stopped.get()) {
      return CompletableFuture.completedFuture(false);
    }
    var capturedAt = Instant.ofEpochMilli(time.instant().toEpochMilli());
    var since = capturedAt.minus(Duration.ofDays(MARKET_WINDOW_DAYS));

    var namesFuture = readKnownNames();
    var townsFuture = readTownDirectory();
    CompletableFuture<Optional<ShopStatsRead.MarketPulse>> marketFuture =
        ports.shopStats().isEmpty()
            ? CompletableFuture.completedFuture(Optional.empty())
            : safe(
                ports
                    .shopStats()
                    .orElseThrow()
                    .marketPulse(since, MARKET_WINDOW_DAYS, TOP_ITEMS_LIMIT, TOP_MERCHANTS_LIMIT)
                    .thenApply(Optional::of),
                Optional.empty(),
                "shop market pulse");
    var plotsFuture =
        ports.creativeStats().isEmpty()
            ? CompletableFuture.completedFuture(List.<CreativeStatsRead.PlotSummary>of())
            : safe(
                ports.creativeStats().orElseThrow().allPlots(PLOTS_LIMIT),
                List.of(),
                "creative plots");
    var gatesFuture =
        ports.stargateStats().isEmpty()
            ? CompletableFuture.completedFuture(List.<StargateStatsRead.NetworkSummary>of())
            : safe(ports.stargateStats().orElseThrow().networks(), List.of(), "stargate networks");
    var botsFuture =
        ports.rwfBotsAnalytics().isEmpty()
            ? CompletableFuture.completedFuture(
                List.<RwfBotsAnalyticsRead.BotPersonalitySummary>of())
            : safe(
                ports.rwfBotsAnalytics().orElseThrow().topPersonalities(BOTS_LIMIT),
                List.of(),
                "rwf bot personalities");
    var mapsFuture =
        ports.rwfAnalytics().isEmpty()
            ? CompletableFuture.completedFuture(List.<RwfAnalyticsRead.MapSummaryRow>of())
            : safe(ports.rwfAnalytics().orElseThrow().mapSummaries(), List.of(), "rwf maps");

    var contextFuture = namesFuture.thenCombine(townsFuture, DomainNames::new);
    var partAFuture = marketFuture.thenCombine(plotsFuture, MarketAndPlots::new);
    var partBFuture =
        gatesFuture
            .thenCombine(botsFuture, GatesAndBots::new)
            .thenCombine(mapsFuture, DomainPartB::new);

    return contextFuture
        .thenCombine(partAFuture, (ctx, a) -> new DomainPartA(ctx, a.market(), a.plots()))
        .thenCombine(partBFuture, (a, b) -> finishDomainSample(capturedAt, a, b.gb().gates(), b));
  }

  private boolean finishDomainSample(
      Instant capturedAt,
      DomainPartA a,
      List<StargateStatsRead.NetworkSummary> gates,
      DomainPartB b) {
    if (stopped.get()) {
      return false;
    }
    var names = a.names().playerNames();
    var townNames = townNamesById(a.names().towns());
    var shopMarket = a.market().map(m -> toShopMarket(m, names)).orElse(null);
    var plots = toCreativePlots(a.plots(), names);
    var stargates = toStargateNetworks(gates, names, townNames);
    var bots = toRwfBots(b.gb().bots());
    var maps = toRwfMaps(b.maps());

    if (shopMarket == null
        && plots.isEmpty()
        && stargates.isEmpty()
        && bots.isEmpty()
        && maps.isEmpty()) {
      return false;
    }

    var hashBasis = new StatsWire.DomainSnapshots("", shopMarket, plots, stargates, bots, maps);
    var hash = sha256(JSON.writeValueAsString(hashBasis));
    if (hash.equals(lastDomainHash.get())) {
      return false;
    }
    lastDomainHash.set(hash);
    var snapshot =
        new StatsWire.DomainSnapshots(
            capturedAt.toString(), shopMarket, plots, stargates, bots, maps);
    service.bufferDomainSnapshots(snapshot);
    return true;
  }

  /**
   * Runs one-time recent RWF match backfill (on first run) and chunked offline player snapshot
   * backfill (25 players per chunk) with per-player SHA-256 deduplication.
   */
  public CompletableFuture<BackfillResult> runBackfill() {
    if (stopped.get() || !backfillRunning.compareAndSet(false, true)) {
      return CompletableFuture.completedFuture(BackfillResult.SKIPPED);
    }
    var capturedAt = Instant.ofEpochMilli(time.instant().toEpochMilli());
    // Read on the calling (main) thread; the rest of the cycle runs off it.
    var online = Set.copyOf(onlinePlayers.get());
    var rwfFuture = backfillRecentRwfMatchesOnce();
    var discoveryFuture = discoverPlayersAndContext(capturedAt);
    return rwfFuture
        .thenCombine(discoveryFuture, RwfAndDiscovery::new)
        .thenCompose(rd ->
            processPlayerChunks(rd.discovery(), rd.rwfQueued())
                .thenCompose(result -> learnSkins(rd.discovery(), online, result)))
        .whenComplete((result, failure) -> {
          backfillRunning.set(false);
          if (failure != null) {
            logger.warn("Stats offline backfill encountered an error", failure);
          } else if (result != null
              && (result.playersBuffered() > 0 || result.rwfMatchesQueued() > 0)) {
            logger.info(
                "Stats backfill buffered {} of {} players ({} chunks) and {} RWF matches",
                result.playersBuffered(),
                result.playersEvaluated(),
                result.chunksProcessed(),
                result.rwfMatchesQueued());
          }
        });
  }

  /**
   * Learns the skin of offline players with none stored, then re-snapshots the ones learned so the
   * hash reaches the site now rather than at the next cycle.
   */
  private CompletableFuture<BackfillResult> learnSkins(
      BackfillDiscovery discovery, Set<UUID> online, BackfillResult result) {
    if (stopped.get()) {
      return CompletableFuture.completedFuture(result);
    }
    return skins
        .run(discovery.orderedUuids(), online)
        .thenCompose(outcome -> {
          var learned = outcome.learned();
          var snapshots =
              learned.stream()
                  .map(uuid ->
                      assembler
                          .assembleOffline(
                              uuid, resolveName(uuid, discovery.names()), discovery.context())
                          .exceptionally(failure -> {
                            logger.warn(
                                "Could not assemble offline stats snapshot for {}: {}",
                                uuid,
                                failure.getMessage());
                            return null;
                          }))
                  .toList();
          return CompletableFuture.allOf(snapshots.toArray(CompletableFuture[]::new))
              .thenApply(ignored -> {
                int rebuffered = 0;
                for (var future : snapshots) {
                  var snapshot = future.getNow(null);
                  if (snapshot != null && !stopped.get() && bufferIfChanged(snapshot)) {
                    rebuffered++;
                  }
                }
                return result.withSkins(outcome, rebuffered);
              });
        });
  }

  private CompletableFuture<Integer> backfillRecentRwfMatchesOnce() {
    if (ports.rwfAnalytics().isEmpty() || !rwfMatchesBackfilled.compareAndSet(false, true)) {
      return CompletableFuture.completedFuture(0);
    }
    return safe(
            ports.rwfAnalytics().orElseThrow().recentMatches(RECENT_RWF_MATCHES_LIMIT),
            List.<RwfAnalyticsRead.MatchSummary>of(),
            "recent rwf matches")
        .thenApply(matches -> {
          if (stopped.get()) {
            return 0;
          }
          int queued = 0;
          for (var summary : matches) {
            // Matches recorded before rwf V3__match_stats have no end reason, which the
            // rwf_match_completed contract requires; they are not completed-match records.
            if (summary.endReason() == null) {
              continue;
            }
            var wire = RwfMatchMapper.toWireEvent(summary);
            var eventId = RwfMatchMapper.deterministicEventId(summary.matchId());
            service.recordEvent(eventId, summary.endedAt(), wire);
            queued++;
          }
          return queued;
        });
  }

  private CompletableFuture<BackfillDiscovery> discoverPlayersAndContext(Instant capturedAt) {
    var namesFuture = readKnownNames();
    var townsFuture = readTownDirectory();
    var discordFuture =
        ports.discordLink().isEmpty()
            ? CompletableFuture.completedFuture(Set.<UUID>of())
            : safe(ports.discordLink().orElseThrow().allLinkedPlayers(), Set.of(), "discord links");

    var setFutures =
        List.of(
            knownSet(ports.economyStats().map(e -> e.knownPlayers()), "economy players"),
            knownSet(ports.skillStats().map(s -> s.knownPlayers()), "skills players"),
            knownSet(ports.trackStats().map(t -> t.knownPlayers()), "tracks players"),
            knownSet(ports.questStats().map(q -> q.knownPlayers()), "quests players"),
            knownSet(ports.townAnalytics().map(t -> t.knownPlayers()), "towns players"),
            knownSet(ports.rwfAnalytics().map(r -> r.knownPlayers()), "rwf players"),
            knownSet(ports.arenaStats().map(a -> a.knownPlayers()), "arena players"),
            safe(vanillaData.discoverPlayerUuids(), Set.of(), "vanilla stats files"));

    var allSetsFuture =
        CompletableFuture.allOf(setFutures.toArray(CompletableFuture[]::new))
            .thenApply(ignored -> {
              var union = new LinkedHashSet<UUID>();
              for (var future : setFutures) {
                union.addAll(future.getNow(Set.of()));
              }
              return union;
            });

    return namesFuture
        .thenCombine(allSetsFuture, (names, union) -> mergeDiscoveredPlayers(names, union))
        .thenCombine(
            townsFuture.thenCombine(discordFuture, TownsAndDiscord::new),
            (players, td) ->
                new BackfillDiscovery(
                    players.orderedUuids(),
                    players.names(),
                    new PlayerSnapshotAssembler.OfflineContext(
                        capturedAt,
                        td.discordLinked(),
                        PlayerSnapshotAssembler.ownerAffiliations(td.towns()))));
  }

  private static DiscoveredPlayers mergeDiscoveredPlayers(
      Map<UUID, String> names, Set<UUID> discoveredUnion) {
    var all = new LinkedHashSet<UUID>(names.keySet());
    all.addAll(discoveredUnion);
    var ordered = new ArrayList<>(all);
    ordered.sort(Comparator.comparing(UUID::toString));
    return new DiscoveredPlayers(List.copyOf(ordered), names);
  }

  private CompletableFuture<BackfillResult> processPlayerChunks(
      BackfillDiscovery discovery, int rwfQueued) {
    var uuids = discovery.orderedUuids();
    if (uuids.isEmpty() || stopped.get()) {
      return CompletableFuture.completedFuture(
          new BackfillResult(0, 0, 0, rwfQueued, SkinBackfill.Outcome.NONE));
    }
    var chunks = partition(uuids, CHUNK_SIZE);
    var state = new ChunkAccumulator(rwfQueued);
    CompletableFuture<Void> chain = CompletableFuture.completedFuture(null);
    for (var chunk : chunks) {
      chain =
          chain.thenCompose(ignored ->
              stopped.get()
                  ? CompletableFuture.completedFuture(null)
                  : processSingleChunk(chunk, discovery, state));
    }
    return chain.thenApply(ignored -> state.toResult());
  }

  private CompletableFuture<Void> processSingleChunk(
      List<UUID> chunk, BackfillDiscovery discovery, ChunkAccumulator state) {
    var futures =
        chunk.stream()
            .map(uuid ->
                assembler
                    .assembleOffline(
                        uuid, resolveName(uuid, discovery.names()), discovery.context())
                    .exceptionally(failure -> {
                      logger.warn(
                          "Could not assemble offline stats snapshot for {}: {}",
                          uuid,
                          failure.getMessage());
                      return null;
                    }))
            .toList();
    return CompletableFuture.allOf(futures.toArray(CompletableFuture[]::new))
        .thenRun(() -> {
          if (stopped.get()) {
            return;
          }
          state.chunksProcessed++;
          for (var future : futures) {
            var snapshot = future.getNow(null);
            if (snapshot == null) {
              continue;
            }
            state.evaluated++;
            if (bufferIfChanged(snapshot)) {
              state.buffered++;
            }
          }
        });
  }

  private boolean bufferIfChanged(StatsWire.PlayerGameplaySnapshot snapshot) {
    var uuid = UUID.fromString(snapshot.playerUuid());
    var hash = hashPlayerSnapshot(snapshot);
    var previous = lastPlayerHashes.put(uuid, hash);
    if (hash.equals(previous)) {
      return false;
    }
    service.bufferPlayerSnapshot(snapshot);
    return true;
  }

  private static String hashPlayerSnapshot(StatsWire.PlayerGameplaySnapshot s) {
    var normalized =
        new StatsWire.PlayerGameplaySnapshot(
            s.playerUuid(),
            s.playerName(),
            "",
            s.nickname(),
            s.primaryGroup(),
            s.crystals(),
            s.rwfCredits(),
            s.townName(),
            s.townKind(),
            s.townRole(),
            s.townClaims(),
            s.powerLevel(),
            s.topSkill(),
            s.topSkillLevel(),
            s.skills(),
            s.tracks(),
            s.questsCompleted(),
            s.arenaBestWaves(),
            s.rwfMatches(),
            s.rwfWins(),
            s.rwfLosses(),
            s.rwfKills(),
            s.rwfDeaths(),
            s.progression(),
            s.rwfDetail(),
            s.arenaDetail(),
            s.vanillaStats(),
            s.worldExtras(),
            s.resources(),
            s.journey(),
            s.firstPlayedAt(),
            s.skinTextureHash());
    return sha256(JSON.writeValueAsString(normalized));
  }

  private static List<List<UUID>> partition(List<UUID> items, int chunkSize) {
    var chunks = new ArrayList<List<UUID>>((items.size() + chunkSize - 1) / chunkSize);
    for (int i = 0; i < items.size(); i += chunkSize) {
      chunks.add(items.subList(i, Math.min(items.size(), i + chunkSize)));
    }
    return List.copyOf(chunks);
  }

  private CompletableFuture<Map<UUID, String>> readKnownNames() {
    return safe(service.store().knownPlayerNames(), Map.of(), "known player names");
  }

  private CompletableFuture<List<TownAnalyticsRead.TownDirectoryEntry>> readTownDirectory() {
    if (ports.townAnalytics().isEmpty()) {
      return CompletableFuture.completedFuture(List.of());
    }
    return safe(ports.townAnalytics().orElseThrow().directory(), List.of(), "town directory");
  }

  private CompletableFuture<Set<UUID>> knownSet(
      java.util.Optional<CompletableFuture<Set<UUID>>> maybeFuture, String label) {
    return maybeFuture
        .map(future -> safe(future, Set.<UUID>of(), label))
        .orElseGet(() -> CompletableFuture.completedFuture(Set.of()));
  }

  private static StatsWire.ShopMarketSnapshot toShopMarket(
      ShopStatsRead.MarketPulse pulse, Map<UUID, String> names) {
    var items =
        pulse.topItems().stream()
            .map(i ->
                new StatsWire.ShopMarketItem(
                    i.material(),
                    Math.max(0, i.trades()),
                    Math.max(0L, i.quantity()),
                    Math.max(0L, i.volume()),
                    Math.max(0L, i.avgPrice()),
                    Math.max(0, i.buyCount()),
                    Math.max(0, i.sellCount())))
            .toList();
    var merchants =
        pulse.topMerchants().stream()
            .map(m ->
                new StatsWire.ShopMerchant(
                    m.ownerUuid().toString(),
                    resolveName(m.ownerUuid(), names),
                    Math.max(0, m.shopsCount()),
                    Math.max(0, m.trades()),
                    Math.max(0L, m.revenue())))
            .toList();
    return new StatsWire.ShopMarketSnapshot(
        Math.max(1, pulse.windowDays()),
        Math.max(0, pulse.activeChestShops()),
        Math.max(0, pulse.totalTrades()),
        Math.max(0L, pulse.totalVolume()),
        items,
        merchants);
  }

  private static List<StatsWire.CreativePlotSnapshot> toCreativePlots(
      List<CreativeStatsRead.PlotSummary> plots, Map<UUID, String> names) {
    return plots.stream()
        .map(p ->
            new StatsWire.CreativePlotSnapshot(
                p.plotX(),
                p.plotZ(),
                p.ownerUuid().toString(),
                resolveName(p.ownerUuid(), names),
                p.name(),
                p.description(),
                p.biome(),
                p.worldX(),
                p.worldZ(),
                Math.max(0.0, p.avgRating()),
                Math.max(0, p.ratingCount()),
                Math.max(0, p.trustedCount())))
        .toList();
  }

  private static List<StatsWire.StargateNetworkSnapshot> toStargateNetworks(
      List<StargateStatsRead.NetworkSummary> networks,
      Map<UUID, String> playerNames,
      Map<UUID, String> townNames) {
    return networks.stream()
        .map(n ->
            new StatsWire.StargateNetworkSnapshot(
                n.name(),
                n.kind(),
                n.ownerUuid() == null ? null : resolveName(n.ownerUuid(), playerNames),
                n.townId() == null ? null : townNames.get(n.townId()),
                Math.max(0, n.gateCount())))
        .toList();
  }

  private static List<StatsWire.RwfBotSnapshot> toRwfBots(
      List<RwfBotsAnalyticsRead.BotPersonalitySummary> bots) {
    return bots.stream()
        .map(b ->
            new StatsWire.RwfBotSnapshot(
                b.personalityId(),
                b.displayName(),
                Math.max(0, b.matches()),
                Math.max(0, b.wins()),
                Math.max(0, b.kills()),
                Math.max(0, b.deaths()),
                Math.max(0, b.plants()),
                Math.max(0, b.defuses()),
                b.mu(),
                Math.max(0.0, b.sigma())))
        .toList();
  }

  private static List<StatsWire.RwfMapSnapshot> toRwfMaps(
      List<RwfAnalyticsRead.MapSummaryRow> maps) {
    return maps.stream()
        .map(m ->
            new StatsWire.RwfMapSnapshot(
                m.mapId(),
                Math.max(0, m.matches()),
                Math.max(0, m.redWins()),
                Math.max(0, m.blueWins()),
                Math.max(0, m.draws()),
                Math.max(0L, m.avgDurationMs()),
                Math.max(0, m.totalKills()),
                Math.max(0, m.totalArms()),
                Math.max(0, m.totalDefuses())))
        .toList();
  }

  private static Map<UUID, String> townNamesById(List<TownAnalyticsRead.TownDirectoryEntry> towns) {
    var map = new LinkedHashMap<UUID, String>(towns.size());
    for (var town : towns) {
      map.put(town.townId(), PlayerSnapshotAssembler.boundTownName(town.name()));
    }
    return Map.copyOf(map);
  }

  /** The recorded name, else {@link PlayerNames#UNKNOWN}: the stats site never shows an id. */
  private static String resolveName(UUID uuid, Map<UUID, String> names) {
    var known = names.get(uuid);
    if (known != null && !known.isBlank()) {
      return CombatClassifier.boundName(known);
    }
    return PlayerNames.UNKNOWN;
  }

  private static String sha256(String input) {
    try {
      var digest = MessageDigest.getInstance("SHA-256");
      return HexFormat.of().formatHex(digest.digest(input.getBytes(StandardCharsets.UTF_8)));
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException("SHA-256 unavailable", e);
    }
  }

  private <T> CompletableFuture<T> safe(CompletableFuture<T> future, T fallback, String what) {
    return future.exceptionally(failure -> {
      logger.warn("Could not read {} during backfill: {}", what, failure.getMessage());
      return fallback;
    });
  }

  private record DomainNames(
      Map<UUID, String> playerNames, List<TownAnalyticsRead.TownDirectoryEntry> towns) {}

  private record MarketAndPlots(
      Optional<ShopStatsRead.MarketPulse> market, List<CreativeStatsRead.PlotSummary> plots) {}

  private record DomainPartA(
      DomainNames names,
      Optional<ShopStatsRead.MarketPulse> market,
      List<CreativeStatsRead.PlotSummary> plots) {}

  private record GatesAndBots(
      List<StargateStatsRead.NetworkSummary> gates,
      List<RwfBotsAnalyticsRead.BotPersonalitySummary> bots) {}

  private record DomainPartB(GatesAndBots gb, List<RwfAnalyticsRead.MapSummaryRow> maps) {}

  private record DiscoveredPlayers(List<UUID> orderedUuids, Map<UUID, String> names) {}

  private record TownsAndDiscord(
      List<TownAnalyticsRead.TownDirectoryEntry> towns, Set<UUID> discordLinked) {}

  private record BackfillDiscovery(
      List<UUID> orderedUuids,
      Map<UUID, String> names,
      PlayerSnapshotAssembler.OfflineContext context) {}

  private record RwfAndDiscovery(int rwfQueued, BackfillDiscovery discovery) {}

  private static final class ChunkAccumulator {
    private final int rwfMatchesQueued;
    private int evaluated;
    private int buffered;
    private int chunksProcessed;

    private ChunkAccumulator(int rwfMatchesQueued) {
      this.rwfMatchesQueued = rwfMatchesQueued;
    }

    private BackfillResult toResult() {
      return new BackfillResult(
          evaluated, buffered, chunksProcessed, rwfMatchesQueued, SkinBackfill.Outcome.NONE);
    }
  }
}
