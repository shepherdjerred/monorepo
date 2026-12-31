package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.towns.NamedTown;
import com.shepherdjerred.thestorm.economy.app.EconomyStatsRead;
import com.shepherdjerred.thestorm.shops.app.ShopStatsRead;
import com.shepherdjerred.thestorm.stats.app.ExportedTowns;
import com.shepherdjerred.thestorm.stats.app.NameFallbacks;
import com.shepherdjerred.thestorm.stats.app.PlayerSnapshotAssembler;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.domain.CombatClassifier;
import com.shepherdjerred.thestorm.stats.domain.TownKind;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead;
import com.shepherdjerred.thestorm.towns.app.TownRead;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.tracks.app.Track;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.OptionalInt;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;

/**
 * Periodic main-thread sampler advancing open session intervals and assembling enriched v3 {@link
 * StatsWire.ServerSnapshot} and {@link StatsWire.PlayerGameplaySnapshot}s asynchronously.
 */
public final class StatsSampler {

  private static final int TOWN_PAGE_SIZE = 25;
  private static final int MAX_TOWN_PAGES = 20;
  private static final int MAX_TOWN_SUMMARIES = 200;
  private static final int MAX_ONLINE_SUMMARY = 256;
  private static final int ECONOMY_FLOW_WINDOW_DAYS = 30;

  private final Server server;
  private final StatsService service;
  private final StatsPaperPorts ports;
  private final PlayerStateReader stateReader;
  private final PlayerSnapshotAssembler assembler;
  private final ServerHealthSampler healthSampler;
  private final InstantSource time;
  private final Logger logger;

  public record Context(
      Server server,
      StatsService service,
      StatsPaperPorts ports,
      PlayerStateReader stateReader,
      @Nullable PlayerSnapshotAssembler assembler,
      @Nullable ServerHealthSampler healthSampler) {

    public Context(
        Server server, StatsService service, StatsPaperPorts ports, PlayerStateReader stateReader) {
      this(server, service, ports, stateReader, null, null);
    }
  }

  public StatsSampler(Context context, InstantSource time, Logger logger) {
    this.server = context.server();
    this.service = context.service();
    this.ports = context.ports();
    this.stateReader = context.stateReader();
    this.assembler =
        context.assembler() != null
            ? context.assembler()
            : new PlayerSnapshotAssembler(
                ports.analytics(),
                service.store(),
                PlayerSnapshotAssembler.SavedPlayerSources.none(),
                logger);
    this.healthSampler =
        context.healthSampler() != null
            ? context.healthSampler()
            : new ServerHealthSampler(server, ports, () -> 0, java.util.Optional::empty);
    this.time = time;
    this.logger = logger;
  }

  /** Runs on Paper's main thread every {@code snapshotIntervalSeconds}. */
  public void sample() {
    var _ = sampleAsync();
  }

  CompletableFuture<Void> sampleAsync() {
    var capturedAt = Instant.ofEpochMilli(time.instant().toEpochMilli());
    var townsData = readTownsOnMainThread();
    var health = healthSampler.latestOrCapture();
    var onlinePlayers = new ArrayList<StatsWire.OnlinePlayerSummary>();
    var captures = new ArrayList<PlayerSnapshotAssembler.LiveCapture>();
    var onlineNames = new HashMap<UUID, String>();

    for (var player : server.getOnlinePlayers()) {
      if (!Humans.isHuman(player)) {
        continue;
      }
      var boundedName = CombatClassifier.boundName(player.getName());
      onlineNames.put(player.getUniqueId(), boundedName);
      var state = stateReader.sample(player);
      service.checkpointPlayer(player.getUniqueId(), state);
      if (!PlayerVisibility.hidden(player) && onlinePlayers.size() < MAX_ONLINE_SUMMARY) {
        var startedAt = service.sessionStartedAt(player.getUniqueId()).orElse(capturedAt);
        onlinePlayers.add(
            new StatsWire.OnlinePlayerSummary(
                player.getUniqueId().toString(),
                boundedName,
                state.mode().wire(),
                state.world().wire(),
                state.afk(),
                state.pingMs(),
                startedAt.toString()));
      }
      if (captures.size() < StatsWire.MAX_PLAYER_SNAPSHOTS_PER_BATCH) {
        captures.add(captureMainThreadPlayer(player, capturedAt, townsData.namesById()));
      }
    }

    int maxPlayers = Math.clamp(server.getMaxPlayers(), 1, 1000);
    var baseServer =
        new BaseServerCapture(
            capturedAt,
            List.copyOf(onlinePlayers),
            maxPlayers,
            townsData,
            health,
            Map.copyOf(onlineNames));

    var serverFuture = enrichServerSnapshot(baseServer);
    var playerFutures = captures.stream().map(assembler::assembleOnline).toList();
    var allFutures = new ArrayList<CompletableFuture<?>>(playerFutures.size() + 1);
    allFutures.add(serverFuture);
    allFutures.addAll(playerFutures);

    return CompletableFuture.allOf(allFutures.toArray(CompletableFuture[]::new))
        .handle((done, failure) -> {
          if (failure != null) {
            logger.warn("Gameplay snapshot enrichment encountered an error", failure);
          }
          var resolvedServer =
              serverFuture.isDone() && !serverFuture.isCompletedExceptionally()
                  ? serverFuture.getNow(fallbackServerSnapshot(baseServer))
                  : fallbackServerSnapshot(baseServer);
          var completed =
              playerFutures.stream()
                  .filter(f -> f.isDone() && !f.isCompletedExceptionally())
                  .map(f -> f.getNow(null))
                  .filter(Objects::nonNull)
                  .toList();
          service.bufferSnapshots(resolvedServer, completed);
          return null;
        });
  }

  /**
   * Captures main-thread player caches before sibling quit handlers clear them, returning a
   * callback to trigger async database enrichment after sibling {@code MONITOR} quit handlers save
   * final arena/minigame records.
   */
  public Runnable prepareQuitSnapshot(Player player) {
    if (!Humans.isHuman(player)) {
      return () -> {};
    }
    var initialAt = Instant.ofEpochMilli(time.instant().toEpochMilli());
    var townNamesById =
        ports.townMembership().isPresent()
                && !(ports.townMembership().orElseThrow() instanceof TownsState)
                && ports.townMembership().flatMap(m -> m.townIdOf(player.getUniqueId())).isPresent()
            ? readTownsOnMainThread().namesById()
            : Map.<UUID, String>of();
    var capture = captureMainThreadPlayer(player, initialAt, townNamesById);
    return () -> {
      var quitAt = Instant.ofEpochMilli(time.instant().toEpochMilli());
      var stamped =
          quitAt.isAfter(capture.capturedAt()) ? withCapturedAt(capture, quitAt) : capture;
      var _ =
          assembler
              .assembleOnline(stamped)
              .whenComplete((snapshot, failure) -> {
                if (failure != null) {
                  logger.warn(
                      "Gameplay snapshot enrichment encountered an error for {}",
                      stamped.playerUuid(),
                      failure);
                  return;
                }
                if (snapshot != null) {
                  service.bufferPlayerSnapshot(snapshot);
                }
              });
    };
  }

  private CompletableFuture<StatsWire.ServerSnapshot> enrichServerSnapshot(BaseServerCapture base) {
    var analytics = ports.analytics();
    if (analytics.townAnalytics().isEmpty() && analytics.economyStats().isEmpty()) {
      return CompletableFuture.completedFuture(fallbackServerSnapshot(base));
    }
    var townsFuture = readEnrichedTowns(base);
    var economyFuture = readEconomySummary(base.capturedAt());
    return townsFuture.thenCombine(
        economyFuture,
        (towns, economy) ->
            new StatsWire.ServerSnapshot(
                base.capturedAt().toString(),
                base.onlinePlayers(),
                base.maxPlayers(),
                towns.size(),
                towns,
                base.health(),
                economy));
  }

  private CompletableFuture<List<StatsWire.TownSummarySnapshot>> readEnrichedTowns(
      BaseServerCapture base) {
    var analytics = ports.analytics();
    if (analytics.townAnalytics().isEmpty()) {
      return CompletableFuture.completedFuture(base.fallbackTowns().summaries());
    }
    var directoryFuture =
        safe(
            analytics.townAnalytics().orElseThrow().directory(),
            List.<TownAnalyticsRead.TownDirectoryEntry>of(),
            "town directory");
    var treasuriesFuture =
        analytics.economyStats().isEmpty()
            ? CompletableFuture.completedFuture(Map.<UUID, Long>of())
            : safe(
                analytics.economyStats().orElseThrow().allTownTreasuries(),
                Map.of(),
                "town treasuries");
    var gatesFuture =
        analytics.stargateStats().isEmpty()
            ? CompletableFuture.completedFuture(Map.<UUID, Integer>of())
            : safe(
                analytics.stargateStats().orElseThrow().townGateCounts(),
                Map.of(),
                "town stargate counts");
    var namesFuture = NameFallbacks.read(service.store(), analytics.nameSources(), logger);

    return directoryFuture
        .thenCombine(treasuriesFuture, DirectoryAndTreasuries::new)
        .thenCombine(
            gatesFuture.thenCombine(namesFuture, GatesAndNames::new),
            (dt, gn) -> mapEnrichedTowns(dt, gn, base.onlineNames()));
  }

  private static List<StatsWire.TownSummarySnapshot> mapEnrichedTowns(
      DirectoryAndTreasuries dt, GatesAndNames gn, Map<UUID, String> onlineNames) {
    var names = new HashMap<>(gn.names());
    names.putAll(onlineNames);
    var result = new ArrayList<StatsWire.TownSummarySnapshot>();
    for (var entry : ExportedTowns.current(dt.entries())) {
      if (result.size() >= MAX_TOWN_SUMMARIES) {
        break;
      }
      var name = PlayerSnapshotAssembler.boundTownName(entry.name());
      if (name.isEmpty()) {
        name = "Unknown";
      }
      var ownerName = entry.ownerUuid() == null ? null : resolveOwnerName(entry.ownerUuid(), names);
      result.add(
          new StatsWire.TownSummarySnapshot(
              name,
              Math.max(0, entry.members()),
              Math.max(0, entry.claims()),
              TownKind.normalize(entry.kind()).wire(),
              Math.max(0, entry.governorLevel()),
              Math.max(0L, dt.treasuries().getOrDefault(entry.townId(), 0L)),
              entry.createdAt().toString(),
              ownerName,
              entry.homeWorld(),
              entry.homeX(),
              entry.homeZ(),
              Math.max(0, entry.activeLeases()),
              Math.max(0, gn.gates().getOrDefault(entry.townId(), 0))));
    }
    return List.copyOf(result);
  }

  private static @Nullable String resolveOwnerName(UUID ownerUuid, Map<UUID, String> names) {
    var found = names.get(ownerUuid);
    return found == null || found.isBlank() ? null : CombatClassifier.boundName(found);
  }

  private CompletableFuture<StatsWire.@Nullable EconomySummarySnapshot> readEconomySummary(
      Instant capturedAt) {
    var analytics = ports.analytics();
    if (analytics.economyStats().isEmpty()) {
      return CompletableFuture.completedFuture(null);
    }
    var econ = analytics.economyStats().orElseThrow();
    var since = capturedAt.minus(Duration.ofDays(ECONOMY_FLOW_WINDOW_DAYS));
    var supplyFuture =
        safe(
            econ.supplySummary(), new EconomyStatsRead.SupplySummary(0L, 0L, 0L), "economy supply");
    var flowsFuture =
        safe(
            econ.dailyLedgerFlows(capturedAt, ECONOMY_FLOW_WINDOW_DAYS),
            List.<EconomyStatsRead.DailyLedgerFlow>of(),
            "economy flows");
    var shopsFuture =
        analytics.shopStats().isEmpty()
            ? CompletableFuture.completedFuture(0)
            : safe(
                analytics
                    .shopStats()
                    .orElseThrow()
                    .marketPulse(since, ECONOMY_FLOW_WINDOW_DAYS, 1, 1)
                    .thenApply(ShopStatsRead.MarketPulse::activeChestShops),
                0,
                "active chest shops");

    return supplyFuture
        .thenCombine(flowsFuture, SupplyAndFlows::new)
        .thenCombine(
            shopsFuture,
            (sf, activeShops) ->
                new StatsWire.EconomySummarySnapshot(
                    Math.max(0L, sf.supply().totalPlayerCrystals()),
                    Math.max(0L, sf.supply().totalTownCrystals()),
                    Math.max(0L, sf.supply().totalRwfCredits()),
                    Math.max(0, activeShops),
                    sf.flows().stream()
                        .map(f ->
                            new StatsWire.EconomyFlowSnapshot(
                                f.day(),
                                f.reason(),
                                Math.max(0L, f.inflows()),
                                Math.max(0L, f.outflows()),
                                f.net()))
                        .toList()));
  }

  private static StatsWire.ServerSnapshot fallbackServerSnapshot(BaseServerCapture base) {
    return new StatsWire.ServerSnapshot(
        base.capturedAt().toString(),
        base.onlinePlayers(),
        base.maxPlayers(),
        base.fallbackTowns().totalTowns(),
        base.fallbackTowns().summaries(),
        base.health(),
        null);
  }

  private TownsCapture readTownsOnMainThread() {
    if (ports.townRead().isEmpty()) {
      return new TownsCapture(0, List.of(), Map.of());
    }
    var townRead = ports.townRead().orElseThrow();
    var summaries = new ArrayList<StatsWire.TownSummarySnapshot>();
    var namesById = new HashMap<UUID, String>();
    int scanned = 0;
    for (int page = 1; page <= MAX_TOWN_PAGES; page++) {
      var listing = townRead.page(page, TOWN_PAGE_SIZE);
      if (listing.towns().isEmpty()) {
        break;
      }
      for (var summary : listing.towns()) {
        scanned++;
        ports
            .townDirectory()
            .flatMap(dir -> dir.named(summary.name()))
            .map(NamedTown::id)
            .ifPresent(id -> namesById.put(id, summary.name()));
        if (summary.isPlayerTown() && summaries.size() < MAX_TOWN_SUMMARIES) {
          summaries.add(toTownWire(summary));
        }
      }
      if (scanned >= listing.total()) {
        break;
      }
    }
    var immutableSummaries = List.copyOf(summaries);
    return new TownsCapture(immutableSummaries.size(), immutableSummaries, Map.copyOf(namesById));
  }

  private static StatsWire.TownSummarySnapshot toTownWire(TownRead.TownSummary summary) {
    var name = PlayerSnapshotAssembler.boundTownName(summary.name());
    if (name.isEmpty()) {
      name = "Unknown";
    }
    int totalClaims = Math.max(0, summary.claims() + summary.protectedChunks());
    return new StatsWire.TownSummarySnapshot(
        name,
        Math.max(0, summary.members()),
        totalClaims,
        TownKind.TOWN.wire(),
        0,
        0L,
        null,
        null,
        null,
        null,
        null,
        0,
        0);
  }

  private PlayerSnapshotAssembler.LiveCapture captureMainThreadPlayer(
      Player player, Instant capturedAt, Map<UUID, String> townNamesById) {
    var uuid = player.getUniqueId();
    var affiliation = resolvePlayerAffiliation(uuid, townNamesById);
    return new PlayerSnapshotAssembler.LiveCapture(
        uuid,
        CombatClassifier.boundName(player.getName()),
        capturedAt,
        stateReader.nickname(player),
        stateReader.primaryGroup(player),
        affiliation,
        captureTracks(player),
        captureQuestsCompleted(uuid),
        stateReader.highestEquippedStormTier(player),
        stateReader.vanillaStats(player),
        stateReader.resources(player),
        stateReader.advancementCounts(player),
        stateReader.skinTextureHash(player));
  }

  private static PlayerSnapshotAssembler.LiveCapture withCapturedAt(
      PlayerSnapshotAssembler.LiveCapture base, Instant updatedAt) {
    return new PlayerSnapshotAssembler.LiveCapture(
        base.playerUuid(),
        base.playerName(),
        updatedAt,
        base.nickname(),
        base.primaryGroup(),
        base.affiliation(),
        base.tracks(),
        base.questsCompleted(),
        base.equippedStormTier(),
        base.vanillaStats(),
        base.resources(),
        base.advancements(),
        base.skinTextureHash());
  }

  private PlayerSnapshotAssembler.TownAffiliation resolvePlayerAffiliation(
      UUID uuid, Map<UUID, String> townNamesById) {
    if (ports.townMembership().isEmpty()) {
      return PlayerSnapshotAssembler.TownAffiliation.NONE;
    }
    var membership = ports.townMembership().orElseThrow();
    if (membership instanceof TownsState state) {
      return resolveFromTownsState(state, uuid);
    }
    return resolveFromFallbackPorts(uuid, townNamesById);
  }

  private static PlayerSnapshotAssembler.TownAffiliation resolveFromTownsState(
      TownsState state, UUID uuid) {
    var residency = state.memberResidency(uuid);
    if (residency.isEmpty()) {
      return PlayerSnapshotAssembler.TownAffiliation.NONE;
    }
    var found = residency.orElseThrow();
    var townName = PlayerSnapshotAssembler.boundTownName(found.name());
    if (townName.isEmpty()) {
      return PlayerSnapshotAssembler.TownAffiliation.NONE;
    }
    return new PlayerSnapshotAssembler.TownAffiliation(
        townName, found.kind(), found.role(), Math.max(0, found.totalClaims()));
  }

  private PlayerSnapshotAssembler.TownAffiliation resolveFromFallbackPorts(
      UUID uuid, Map<UUID, String> townNamesById) {
    int townClaims =
        ports
            .townRead()
            .map(read -> read.claims(uuid))
            .filter(OptionalInt::isPresent)
            .map(OptionalInt::getAsInt)
            .orElse(0);
    var townId = ports.townMembership().flatMap(m -> m.townIdOf(uuid));
    if (townId.isEmpty()) {
      return new PlayerSnapshotAssembler.TownAffiliation(null, null, null, Math.max(0, townClaims));
    }
    var resolvedName = townNamesById.get(townId.orElseThrow());
    if (resolvedName == null || resolvedName.isBlank()) {
      return new PlayerSnapshotAssembler.TownAffiliation(null, null, null, Math.max(0, townClaims));
    }
    var townName = PlayerSnapshotAssembler.boundTownName(resolvedName);
    var townRole =
        ports.townMembership().orElseThrow().manages(uuid, townId.orElseThrow())
            ? "assistant"
            : "member";
    return new PlayerSnapshotAssembler.TownAffiliation(
        townName, TownKind.TOWN.wire(), townRole, Math.max(0, townClaims));
  }

  private @Nullable Map<String, Integer> captureTracks(Player player) {
    if (ports.trackLevels().isEmpty()) {
      return Map.of();
    }
    var levels = ports.trackLevels().orElseThrow();
    if (!levels.isLoaded(player.getUniqueId())) {
      return null;
    }
    var loadedTracks = new LinkedHashMap<String, Integer>();
    for (var track : Track.values()) {
      loadedTracks.put(track.id(), Math.max(0, levels.level(player, track)));
    }
    return Map.copyOf(loadedTracks);
  }

  private @Nullable Integer captureQuestsCompleted(UUID playerUuid) {
    if (ports.questCompletions().isEmpty()) {
      return 0;
    }
    var counted = ports.questCompletions().orElseThrow().counted(playerUuid);
    return counted.isPresent() ? Math.max(0, counted.getAsInt()) : null;
  }

  private <T> CompletableFuture<T> safe(CompletableFuture<T> future, T fallback, String what) {
    return future.exceptionally(failure -> {
      logger.warn("Could not read {} for server snapshot: {}", what, failure.getMessage());
      return fallback;
    });
  }

  private record TownsCapture(
      int totalTowns, List<StatsWire.TownSummarySnapshot> summaries, Map<UUID, String> namesById) {}

  private record BaseServerCapture(
      Instant capturedAt,
      List<StatsWire.OnlinePlayerSummary> onlinePlayers,
      int maxPlayers,
      TownsCapture fallbackTowns,
      StatsWire.ServerHealthSnapshot health,
      Map<UUID, String> onlineNames) {}

  private record DirectoryAndTreasuries(
      List<TownAnalyticsRead.TownDirectoryEntry> entries, Map<UUID, Long> treasuries) {}

  private record GatesAndNames(Map<UUID, Integer> gates, Map<UUID, String> names) {}

  private record SupplyAndFlows(
      EconomyStatsRead.SupplySummary supply, List<EconomyStatsRead.DailyLedgerFlow> flows) {}
}
