package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.arena.app.store.ArenaStatsRead;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.qol.app.QolStatsRead;
import com.shepherdjerred.thestorm.quests.app.QuestStatsRead;
import com.shepherdjerred.thestorm.rwf.app.store.RwfAnalyticsRead;
import com.shepherdjerred.thestorm.rwfbots.app.RwfBotsAnalyticsRead;
import com.shepherdjerred.thestorm.skills.app.SkillProgress;
import com.shepherdjerred.thestorm.skills.app.SkillStatsRead;
import com.shepherdjerred.thestorm.stats.domain.CombatClassifier;
import com.shepherdjerred.thestorm.stats.domain.TownKind;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead;
import com.shepherdjerred.thestorm.tracks.app.TrackStatsRead;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;

/**
 * Assembles complete v3 {@link StatsWire.PlayerGameplaySnapshot}s off-thread for both online
 * players (combining main-thread captures) and offline players during backfill.
 */
public final class PlayerSnapshotAssembler {

  private static final long MAX_BALANCE = 9_000_000_000_000_000L;
  private static final int TOP_BONDS_LIMIT = 10;

  /** Survival arena best event on the wire: the highest round reached, e.g. {@code round_12}. */
  private static final String SURVIVAL_ROUND_PREFIX = "round_";

  private final StatsAnalyticsPorts ports;
  private final StatsStore statsStore;
  private final VanillaPlayerData vanillaData;
  private final FirstPlayedRead firstPlayedRead;
  private final Logger logger;

  /** What the game server saved about players: vanilla files and first-join times. */
  public record SavedPlayerSources(VanillaPlayerData vanillaData, FirstPlayedRead firstPlayed) {

    /** No saved player data, for runtimes without a game server's files. */
    public static SavedPlayerSources none() {
      return new SavedPlayerSources(VanillaPlayerData.empty(), FirstPlayedRead.unknown());
    }
  }

  public PlayerSnapshotAssembler(
      StatsAnalyticsPorts ports,
      StatsStore statsStore,
      SavedPlayerSources savedPlayers,
      Logger logger) {
    this.ports = ports;
    this.statsStore = statsStore;
    this.vanillaData = savedPlayers.vanillaData();
    this.firstPlayedRead = savedPlayers.firstPlayed();
    this.logger = logger;
  }

  public record TownAffiliation(
      @Nullable String townName,
      @Nullable String townKind,
      @Nullable String townRole,
      int townClaims) {
    public static final TownAffiliation NONE = new TownAffiliation(null, null, null, 0);
  }

  public record LiveCapture(
      UUID playerUuid,
      String playerName,
      Instant capturedAt,
      @Nullable String nickname,
      String primaryGroup,
      TownAffiliation affiliation,
      @Nullable Map<String, Integer> tracks,
      @Nullable Integer questsCompleted,
      int equippedStormTier,
      StatsWire.@Nullable PlayerVanillaStatsSnapshot vanillaStats,
      StatsWire.@Nullable PlayerResources resources,
      VanillaPlayerData.@Nullable AdvancementCounts advancements,
      @Nullable String skinTextureHash) {}

  public record OfflineContext(
      Instant capturedAt, Set<UUID> discordLinkedPlayers, Map<UUID, TownAffiliation> ownerTowns) {
    public OfflineContext {
      discordLinkedPlayers = Set.copyOf(discordLinkedPlayers);
      ownerTowns = Map.copyOf(ownerTowns);
    }
  }

  /** Enriches a live main-thread player capture into a full v3 snapshot off-thread. */
  public CompletableFuture<StatsWire.PlayerGameplaySnapshot> assembleOnline(LiveCapture base) {
    var uuid = base.playerUuid();
    var coreFuture = readCoreProgress(uuid, base.capturedAt(), null);
    var detailFuture = readDetailSlices(uuid, false);
    return coreFuture
        .thenCombine(detailFuture, OnlineProgress::new)
        .thenCompose(progress ->
            rememberObservedSkin(uuid, base.skinTextureHash(), progress.detail().skin())
                .thenApply(stored -> buildOnline(base, progress.core(), progress.detail())));
  }

  /** Assembles a complete v3 snapshot for an offline player from stored tables and JSON files. */
  public CompletableFuture<StatsWire.PlayerGameplaySnapshot> assembleOffline(
      UUID playerUuid, String playerName, OfflineContext context) {
    var discordKnown = context.discordLinkedPlayers().contains(playerUuid);
    var coreFuture = readCoreProgress(playerUuid, context.capturedAt(), discordKnown);
    var detailFuture = readDetailSlices(playerUuid, true);
    var affiliation = context.ownerTowns().getOrDefault(playerUuid, TownAffiliation.NONE);
    var target = new OfflineTarget(playerUuid, playerName, context.capturedAt(), affiliation);
    return coreFuture.thenCombine(
        detailFuture, (core, detail) -> buildOffline(target, core, detail));
  }

  private CompletableFuture<CoreProgress> readCoreProgress(
      UUID playerUuid, Instant at, @Nullable Boolean preloadedDiscordLinked) {
    var balancesFuture = readBalances(playerUuid);
    var skillsFuture = readSkills(playerUuid);
    var trackFuture = readTracks(playerUuid);
    var questFuture = readQuests(playerUuid);
    var discordFuture = readDiscordLinked(playerUuid, preloadedDiscordLinked);
    var townExtrasFuture = readTownExtras(playerUuid, at);
    var countersFuture = readCounters(playerUuid);
    var fociFuture = readSpellFoci(playerUuid);

    return balancesFuture
        .thenCombine(skillsFuture, BalancesAndSkills::new)
        .thenCombine(trackFuture, (bs, tracks) -> new CorePartA(bs.balances(), bs.skills(), tracks))
        .thenCombine(questFuture.thenCombine(discordFuture, QuestsAndDiscord::new), CorePartAB::new)
        .thenCombine(
            townExtrasFuture
                .thenCombine(countersFuture, TownAndCounters::new)
                .thenCombine(fociFuture, CorePartC::new),
            (ab, c) ->
                new CoreProgress(
                    ab.a().balances(),
                    ab.a().skills(),
                    ab.a().tracks(),
                    ab.b().quests(),
                    ab.b().discordLinked(),
                    c.tc().townExtras(),
                    c.tc().counters(),
                    c.spellFoci()));
  }

  private CompletableFuture<DetailSlices> readDetailSlices(
      UUID playerUuid, boolean loadVanillaFiles) {
    var arenaFuture = readArena(playerUuid);
    var rwfFuture = readRwfBundle(playerUuid);
    var worldExtrasFuture = readWorldExtras(playerUuid);
    var vanillaFuture =
        loadVanillaFiles
            ? readVanillaFiles(playerUuid)
            : CompletableFuture.completedFuture(VanillaPlayerData.SavedPlayerData.EMPTY);
    var journeyFuture = readJourney(playerUuid);
    var firstPlayedFuture = readFirstPlayed(playerUuid);
    var skinFuture = readSkin(playerUuid);
    return arenaFuture
        .thenCombine(rwfFuture, ArenaAndRwf::new)
        .thenCombine(
            worldExtrasFuture
                .thenCombine(vanillaFuture, WorldAndVanilla::new)
                .thenCombine(
                    journeyFuture.thenCombine(skinFuture, JourneyAndSkin::new),
                    WorldVanillaJourney::new),
            ArenaRwfWorldVanillaJourney::new)
        .thenCombine(
            firstPlayedFuture,
            (arwvj, firstPlayed) ->
                new DetailSlices(
                    arwvj.ar().arena(),
                    arwvj.ar().rwf(),
                    arwvj.wvj().wv().worldExtras(),
                    arwvj.wvj().wv().vanilla(),
                    arwvj.wvj().journeyAndSkin().journey(),
                    firstPlayed,
                    arwvj.wvj().journeyAndSkin().skin()));
  }

  private CompletableFuture<Optional<Instant>> readFirstPlayed(UUID playerUuid) {
    return safe(
        firstPlayedRead.firstPlayed(playerUuid), Optional.empty(), "first-join time", playerUuid);
  }

  private CompletableFuture<StatsStore.Skin> readSkin(UUID playerUuid) {
    return safe(statsStore.readSkin(playerUuid), StatsStore.Skin.UNKNOWN, "skin", playerUuid);
  }

  /**
   * Persists the skin a live profile reports when it differs from the stored one, so offline
   * snapshots keep it. A failed write is logged and does not fail the snapshot.
   */
  private CompletableFuture<Void> rememberObservedSkin(
      UUID playerUuid, @Nullable String observed, StatsStore.Skin stored) {
    if (Objects.equals(observed, stored.textureHash())) {
      return CompletableFuture.completedFuture(null);
    }
    return statsStore
        .recordSkinTextureHash(playerUuid, observed)
        .exceptionally(failure -> {
          logger.warn(
              "Could not store skin texture hash for {}: {}", playerUuid, failure.getMessage());
          return null;
        });
  }

  private CompletableFuture<Optional<StatsWire.PlayerJourney>> readJourney(UUID playerUuid) {
    return safe(
        statsStore.readJourney(playerUuid).thenApply(stored -> stored.map(this::toWireJourney)),
        Optional.empty(),
        "spawn journey",
        playerUuid);
  }

  private StatsWire.PlayerJourney toWireJourney(StatsStore.Journey journey) {
    var leftSpawnAt = journey.leftSpawnAt();
    return new StatsWire.PlayerJourney(leftSpawnAt == null ? null : leftSpawnAt.toString());
  }

  private CompletableFuture<WalletBalances> readBalances(UUID playerUuid) {
    if (ports.wallets().isEmpty()) {
      return CompletableFuture.completedFuture(WalletBalances.ZERO);
    }
    var wallets = ports.wallets().orElseThrow();
    var account = new AccountId.Player(playerUuid);
    var crystalsFuture = wallets.balance(account, CurrencyId.CRYSTALS).thenApply(Money::amount);
    var rwfCreditsFuture =
        wallets.balance(account, CurrencyId.RWF_CREDITS).thenApply(Money::amount);
    return crystalsFuture.thenCombine(rwfCreditsFuture, WalletBalances::new);
  }

  private CompletableFuture<SkillSnapshot> readSkills(UUID playerUuid) {
    if (ports.skillStats().isPresent()) {
      return safe(
          ports
              .skillStats()
              .orElseThrow()
              .detailedProgress(playerUuid)
              .thenApply(PlayerSnapshotAssembler::fromDetailedSkills),
          SkillSnapshot.EMPTY,
          "detailed skills",
          playerUuid);
    }
    if (ports.skillLevels().isEmpty()) {
      return CompletableFuture.completedFuture(SkillSnapshot.EMPTY);
    }
    return safe(
        ports
            .skillLevels()
            .orElseThrow()
            .progress(playerUuid)
            .thenApply(PlayerSnapshotAssembler::fromBasicSkills),
        SkillSnapshot.EMPTY,
        "skill levels",
        playerUuid);
  }

  private static SkillSnapshot fromDetailedSkills(SkillStatsRead.DetailedSkillProgress detailed) {
    var top = topSkillEntry(detailed.levels());
    return new SkillSnapshot(
        Math.max(0, detailed.powerLevel()),
        top.map(Map.Entry::getKey).orElse(null),
        top.map(Map.Entry::getValue).orElse(0),
        detailed.levels(),
        detailed.experience());
  }

  private static SkillSnapshot fromBasicSkills(SkillProgress progress) {
    var top = topSkillEntry(progress.levels());
    return new SkillSnapshot(
        Math.max(0, progress.powerLevel()),
        top.map(Map.Entry::getKey).orElse(null),
        top.map(Map.Entry::getValue).orElse(0),
        progress.levels(),
        Map.of());
  }

  private static Optional<Map.Entry<String, Integer>> topSkillEntry(Map<String, Integer> levels) {
    return levels.entrySet().stream()
        .filter(entry -> entry.getValue() > 0)
        .max(
            Map.Entry.<String, Integer>comparingByValue()
                .thenComparing(Map.Entry.comparingByKey()));
  }

  private CompletableFuture<TrackStatsRead.PlayerTrackSummary> readTracks(UUID playerUuid) {
    if (ports.trackStats().isEmpty()) {
      return CompletableFuture.completedFuture(TrackStatsRead.PlayerTrackSummary.EMPTY);
    }
    return safe(
        ports.trackStats().orElseThrow().playerSummary(playerUuid),
        TrackStatsRead.PlayerTrackSummary.EMPTY,
        "track stats",
        playerUuid);
  }

  private CompletableFuture<QuestStatsRead.PlayerQuestDetail> readQuests(UUID playerUuid) {
    if (ports.questStats().isEmpty()) {
      return CompletableFuture.completedFuture(QuestStatsRead.PlayerQuestDetail.EMPTY);
    }
    return safe(
        ports.questStats().orElseThrow().playerDetail(playerUuid),
        QuestStatsRead.PlayerQuestDetail.EMPTY,
        "quest stats",
        playerUuid);
  }

  private CompletableFuture<Boolean> readDiscordLinked(
      UUID playerUuid, @Nullable Boolean preloaded) {
    if (preloaded != null) {
      return CompletableFuture.completedFuture(preloaded);
    }
    if (ports.discordLink().isEmpty()) {
      return CompletableFuture.completedFuture(false);
    }
    return safe(
        ports.discordLink().orElseThrow().isLinked(playerUuid),
        false,
        "discord link status",
        playerUuid);
  }

  private CompletableFuture<TownAnalyticsRead.PlayerTownExtras> readTownExtras(
      UUID playerUuid, Instant at) {
    if (ports.townAnalytics().isEmpty()) {
      return CompletableFuture.completedFuture(TownAnalyticsRead.PlayerTownExtras.untouched());
    }
    return safe(
        ports.townAnalytics().orElseThrow().playerExtras(playerUuid, at),
        TownAnalyticsRead.PlayerTownExtras.untouched(),
        "town extras",
        playerUuid);
  }

  private CompletableFuture<StatsStore.PlayerCounters> readCounters(UUID playerUuid) {
    return safe(
        statsStore.readPlayerCounters(playerUuid),
        StatsStore.PlayerCounters.EMPTY,
        "player counters",
        playerUuid);
  }

  private CompletableFuture<Integer> readSpellFoci(UUID playerUuid) {
    if (ports.spellStats().isEmpty()) {
      return CompletableFuture.completedFuture(0);
    }
    return safe(
        ports.spellStats().orElseThrow().focusCount(playerUuid), 0, "spell foci count", playerUuid);
  }

  private CompletableFuture<ArenaBundle> readArena(UUID playerUuid) {
    if (ports.arenaStats().isPresent()) {
      return safe(
          ports
              .arenaStats()
              .orElseThrow()
              .playerSummary(playerUuid)
              .thenApply(PlayerSnapshotAssembler::fromArenaSummary),
          ArenaBundle.EMPTY,
          "arena stats",
          playerUuid);
    }
    return readLegacyArenaWaves(playerUuid)
        .thenApply(waves -> new ArenaBundle(waves, 0, List.of()));
  }

  private static ArenaBundle fromArenaSummary(ArenaStatsRead.PlayerArenaSummary summary) {
    var survivalList =
        summary.survivalProgress().values().stream()
            .map(p ->
                new StatsWire.SurvivalArenaProgress(
                    p.arenaId(),
                    Math.max(0, p.runs()),
                    Math.max(0L, p.xp()),
                    p.bestEvent() > 0 ? SURVIVAL_ROUND_PREFIX + p.bestEvent() : null))
            .toList();
    return new ArenaBundle(summary.bestWaves(), Math.max(0, summary.vaultsClaimed()), survivalList);
  }

  private CompletableFuture<Map<String, Integer>> readLegacyArenaWaves(UUID playerUuid) {
    if (ports.arenaCatalog().isEmpty() || ports.arenaRecords().isEmpty()) {
      return CompletableFuture.completedFuture(Map.of());
    }
    var records = ports.arenaRecords().orElseThrow();
    CompletableFuture<Map<String, Integer>> acc =
        CompletableFuture.completedFuture(new LinkedHashMap<>());
    for (var arenaId : ports.arenaCatalog().orElseThrow().ids()) {
      var waveFuture = records.bestWave(playerUuid, arenaId);
      acc =
          acc.thenCombine(
              waveFuture,
              (map, wave) -> {
                if (wave.isPresent() && wave.getAsInt() > 0) {
                  map.put(arenaId, wave.getAsInt());
                }
                return map;
              });
    }
    return safe(acc.thenApply(Map::copyOf), Map.of(), "arena best waves", playerUuid);
  }

  private CompletableFuture<RwfBundle> readRwfBundle(UUID playerUuid) {
    var totalsFuture =
        ports.rwfStats().isEmpty()
            ? CompletableFuture.completedFuture(
                Optional.<com.shepherdjerred.thestorm.rwf.app.store.StatsStore.Totals>empty())
            : safe(
                ports.rwfStats().orElseThrow().totals(playerUuid),
                Optional.empty(),
                "rwf totals",
                playerUuid);
    var extrasFuture =
        ports.rwfAnalytics().isEmpty()
            ? CompletableFuture.completedFuture(
                new RwfAnalyticsRead.PlayerRwfExtras(0, 0, 0, 0L, 0, 0, 0))
            : safe(
                ports.rwfAnalytics().orElseThrow().playerExtras(playerUuid),
                new RwfAnalyticsRead.PlayerRwfExtras(0, 0, 0, 0L, 0, 0, 0),
                "rwf extras",
                playerUuid);
    var kitsFuture =
        ports.rwfAnalytics().isEmpty()
            ? CompletableFuture.completedFuture(List.<RwfAnalyticsRead.KitStatsRow>of())
            : safe(
                ports.rwfAnalytics().orElseThrow().kitStats(playerUuid),
                List.of(),
                "rwf kit stats",
                playerUuid);
    var bondsFuture =
        ports.rwfBotsAnalytics().isEmpty()
            ? CompletableFuture.completedFuture(
                List.<RwfBotsAnalyticsRead.PlayerBotBondSummary>of())
            : safe(
                ports.rwfBotsAnalytics().orElseThrow().topBonds(playerUuid, TOP_BONDS_LIMIT),
                List.of(),
                "rwf bot bonds",
                playerUuid);

    return totalsFuture
        .thenCombine(extrasFuture, TotalsAndExtras::new)
        .thenCombine(
            kitsFuture.thenCombine(bondsFuture, KitsAndBonds::new),
            (te, kb) -> new RwfBundle(te.totals(), te.extras(), kb.kits(), kb.bonds()));
  }

  private CompletableFuture<WorldExtrasBundle> readWorldExtras(UUID playerUuid) {
    var homesFuture =
        ports.homeStore().isEmpty()
            ? CompletableFuture.completedFuture(0)
            : safe(
                ports.homeStore().orElseThrow().homes(playerUuid).thenApply(List::size),
                0,
                "home count",
                playerUuid);
    var qolFuture =
        ports.qolStats().isEmpty()
            ? CompletableFuture.completedFuture(QolStatsRead.PlayerQolSummary.EMPTY)
            : safe(
                ports.qolStats().orElseThrow().playerSummary(playerUuid),
                QolStatsRead.PlayerQolSummary.EMPTY,
                "qol stats",
                playerUuid);
    var shopsFuture =
        ports.shopStats().isEmpty()
            ? CompletableFuture.completedFuture(0)
            : safe(
                ports.shopStats().orElseThrow().ownerShopCount(playerUuid),
                0,
                "chest shop count",
                playerUuid);
    var gatesFuture =
        ports.stargateStats().isEmpty()
            ? CompletableFuture.completedFuture(0)
            : safe(
                ports.stargateStats().orElseThrow().playerGateCount(playerUuid),
                0,
                "stargate count",
                playerUuid);
    return homesFuture
        .thenCombine(qolFuture, HomesAndQol::new)
        .thenCombine(
            shopsFuture.thenCombine(gatesFuture, ShopsAndGates::new),
            (hq, sg) -> new WorldExtrasBundle(hq.homes(), hq.qol(), sg.shops(), sg.gates()));
  }

  private CompletableFuture<VanillaPlayerData.SavedPlayerData> readVanillaFiles(UUID playerUuid) {
    return safe(
        vanillaData.readPlayer(playerUuid),
        VanillaPlayerData.SavedPlayerData.EMPTY,
        "vanilla player files",
        playerUuid);
  }

  private StatsWire.PlayerGameplaySnapshot buildOnline(
      LiveCapture base, CoreProgress core, DetailSlices detail) {
    var tracks = base.tracks() != null ? base.tracks() : nullableTracks(core.tracks());
    var questsCompleted =
        base.questsCompleted() != null
            ? base.questsCompleted()
            : (ports.questStats().isPresent()
                ? Math.max(0, core.quests().questsCompleted())
                : null);
    var advancements =
        base.advancements() != null
            ? base.advancements()
            : VanillaPlayerData.AdvancementCounts.EMPTY;
    var parts =
        new SnapshotBuildArgs(
            base.playerUuid(),
            base.playerName(),
            base.capturedAt(),
            base.nickname(),
            base.primaryGroup(),
            base.affiliation(),
            tracks,
            questsCompleted,
            base.equippedStormTier(),
            base.vanillaStats(),
            base.resources(),
            advancements,
            base.skinTextureHash());
    return assembleSnapshot(parts, core, detail);
  }

  private StatsWire.PlayerGameplaySnapshot buildOffline(
      OfflineTarget target, CoreProgress core, DetailSlices detail) {
    var tracks = nullableTracks(core.tracks());
    Integer questsCompleted =
        ports.questStats().isPresent() ? Math.max(0, core.quests().questsCompleted()) : null;
    var parts =
        new SnapshotBuildArgs(
            target.playerUuid(),
            CombatClassifier.boundName(target.playerName()),
            target.capturedAt(),
            null,
            "default",
            target.affiliation(),
            tracks,
            questsCompleted,
            0,
            detail.vanilla().vanillaStats(),
            detail.vanilla().resources(),
            detail.vanilla().advancements(),
            detail.skin().textureHash());
    return assembleSnapshot(parts, core, detail);
  }

  private static StatsWire.PlayerGameplaySnapshot assembleSnapshot(
      SnapshotBuildArgs args, CoreProgress core, DetailSlices detail) {
    var totals = detail.rwf().totals();
    int rwfMatches = totals.map(t -> Math.max(0, t.matches())).orElse(0);
    int rwfWins = totals.map(t -> Math.max(0, t.wins())).orElse(0);
    int rwfLosses = totals.map(t -> Math.max(0, t.losses())).orElse(0);
    int rwfKills = totals.map(t -> Math.max(0, t.kills())).orElse(0);
    int rwfDeaths = totals.map(t -> Math.max(0, t.deaths())).orElse(0);
    long clampedCrystals = Math.clamp(core.balances().crystals(), 0L, MAX_BALANCE);
    long clampedRwfCredits = Math.clamp(core.balances().rwfCredits(), 0L, MAX_BALANCE);

    var progression = buildProgression(args, core);
    var rwfDetail = buildRwfDetail(detail.rwf());
    var arenaDetail =
        new StatsWire.PlayerArenaDetailSnapshot(
            Math.max(0, core.counters().arenaRuns()),
            Math.max(0, core.counters().arenaVictories()),
            detail.arena().vaultsClaimed(),
            null,
            detail.arena().survivalProgress());
    var worldExtras =
        new StatsWire.PlayerWorldExtrasSnapshot(
            Math.max(0, detail.worldExtras().homes()),
            Math.max(0, detail.worldExtras().qol().gravesCreated()),
            Math.max(0, detail.worldExtras().qol().gravesRecovered()),
            Math.max(0, detail.worldExtras().qol().gravesExpired()),
            Math.max(0, detail.worldExtras().qol().depositBanksCount()),
            Math.max(0, detail.worldExtras().chestShops()),
            Math.max(0, core.townExtras().marketParcelsOwned()),
            Math.max(0, detail.worldExtras().stargates()));

    return new StatsWire.PlayerGameplaySnapshot(
        args.playerUuid().toString(),
        args.playerName(),
        args.capturedAt().toString(),
        args.nickname(),
        args.primaryGroup(),
        clampedCrystals,
        clampedRwfCredits,
        args.affiliation().townName(),
        args.affiliation().townKind(),
        args.affiliation().townRole(),
        args.affiliation().townClaims(),
        core.skills().powerLevel(),
        core.skills().topSkill(),
        core.skills().topSkillLevel(),
        core.skills().levels(),
        args.tracks(),
        args.questsCompleted(),
        detail.arena().bestWaves(),
        rwfMatches,
        rwfWins,
        rwfLosses,
        rwfKills,
        rwfDeaths,
        progression,
        rwfDetail,
        arenaDetail,
        args.vanillaStats(),
        worldExtras,
        args.resources(),
        detail.journey().orElse(null),
        detail.firstPlayed().map(Instant::toString).orElse(null),
        args.skinTextureHash());
  }

  private static StatsWire.PlayerProgressionSnapshot buildProgression(
      SnapshotBuildArgs args, CoreProgress core) {
    var spellBreakdown = core.counters().spellCasts();
    int spellCastsTotal = spellBreakdown.values().stream().mapToInt(v -> Math.max(0, v)).sum();
    int foci = Math.max(0, core.spellFoci());
    int spellsUnlocked = Math.max(spellBreakdown.size(), foci);
    int highestTier = Math.max(core.counters().highestStormTier(), args.equippedStormTier());
    return new StatsWire.PlayerProgressionSnapshot(
        core.skills().xp(),
        core.tracks().primaryTrack(),
        Math.clamp(highestTier, 0, 5),
        core.discordLinked(),
        core.townExtras().pvpOptIn(),
        Math.max(0L, core.quests().points()),
        core.quests().collections().size(),
        core.quests().reputations(),
        Math.max(0, core.quests().dailyBountiesCompleted()),
        Math.max(0, core.quests().weeklyBountiesCompleted()),
        Math.max(0, spellCastsTotal),
        Math.max(0, spellsUnlocked),
        foci,
        spellBreakdown,
        Math.max(0, args.advancements().stormCount()),
        Math.max(0, args.advancements().vanillaCount()),
        args.advancements().byTab(),
        Math.max(0, core.counters().highestMobLevel()));
  }

  private static StatsWire.PlayerRwfDetailSnapshot buildRwfDetail(RwfBundle rwf) {
    var totals = rwf.totals();
    var extras = rwf.extras();
    var kitStats =
        rwf.kits().stream()
            .map(k ->
                new StatsWire.PlayerRwfKit(
                    k.kit(),
                    Math.max(0, k.matches()),
                    Math.max(0, k.wins()),
                    Math.max(0, k.losses()),
                    Math.max(0, k.kills()),
                    Math.max(0, k.assists()),
                    Math.max(0, k.deaths()),
                    Math.max(0, k.bestStreak()),
                    Math.max(0L, k.timeMs())))
            .toList();
    var bonds =
        rwf.bonds().stream()
            .map(b ->
                new StatsWire.PlayerBotBond(
                    b.personalityId(),
                    b.botName(),
                    Math.max(0, b.level()),
                    Math.max(0, b.points()),
                    Math.max(0, b.matchesTogether()),
                    Math.max(0, b.winsTogether()),
                    Math.max(0, b.matchesAgainst()),
                    Math.max(0, b.clutchSaves()),
                    Math.max(0, b.coObjectives())))
            .toList();
    return new StatsWire.PlayerRwfDetailSnapshot(
        totals.map(t -> Math.max(0, t.assists())).orElse(0),
        totals.map(t -> Math.max(0, t.suicides())).orElse(0),
        totals.map(t -> Math.max(0, t.winStreak())).orElse(0),
        totals.map(t -> Math.max(0, t.bestWinStreak())).orElse(0),
        totals.map(t -> Math.max(0, t.bestStreak())).orElse(0),
        totals.map(t -> Math.max(0L, t.time().toMillis())).orElse(0L),
        totals.map(t -> Math.max(0, t.steaks())).orElse(0),
        Math.max(0, extras.arms()),
        Math.max(0, extras.defuses()),
        Math.max(0, extras.explosions()),
        Math.max(0L, extras.damageDealt()),
        Math.max(0, extras.shotsFired()),
        Math.max(0, extras.shotsHit()),
        Math.max(0, extras.kitsOwned()),
        kitStats,
        bonds);
  }

  private @Nullable Map<String, Integer> nullableTracks(TrackStatsRead.PlayerTrackSummary summary) {
    if (ports.trackStats().isEmpty()) {
      return null;
    }
    return summary.levels();
  }

  /**
   * Builds a map of town owner UUID to town affiliation from directory entries for offline users.
   */
  public static Map<UUID, TownAffiliation> ownerAffiliations(
      List<TownAnalyticsRead.TownDirectoryEntry> directory) {
    var result = new LinkedHashMap<UUID, TownAffiliation>();
    for (var entry : directory) {
      if (entry.ownerUuid() == null) {
        continue;
      }
      var name = boundTownName(entry.name());
      if (name.isEmpty()) {
        continue;
      }
      var kind = TownKind.normalize(entry.kind());
      if (kind == TownKind.HERITAGE) {
        continue;
      }
      result.putIfAbsent(
          entry.ownerUuid(),
          new TownAffiliation(name, kind.wire(), "owner", Math.max(0, entry.claims())));
    }
    return Map.copyOf(result);
  }

  public static String boundTownName(String rawName) {
    var stripped = rawName.strip();
    return stripped.length() > 80 ? stripped.substring(0, 80) : stripped;
  }

  private <T> CompletableFuture<T> safe(
      CompletableFuture<T> future, T fallback, String what, UUID playerUuid) {
    return future.exceptionally(failure -> {
      logger.warn("Could not read {} for {}: {}", what, playerUuid, failure.getMessage());
      return fallback;
    });
  }

  private record WalletBalances(long crystals, long rwfCredits) {
    static final WalletBalances ZERO = new WalletBalances(0L, 0L);
  }

  private record SkillSnapshot(
      int powerLevel,
      @Nullable String topSkill,
      int topSkillLevel,
      Map<String, Integer> levels,
      Map<String, Long> xp) {
    static final SkillSnapshot EMPTY = new SkillSnapshot(0, null, 0, Map.of(), Map.of());
  }

  private record BalancesAndSkills(WalletBalances balances, SkillSnapshot skills) {}

  private record CorePartA(
      WalletBalances balances, SkillSnapshot skills, TrackStatsRead.PlayerTrackSummary tracks) {}

  private record QuestsAndDiscord(QuestStatsRead.PlayerQuestDetail quests, boolean discordLinked) {}

  private record CorePartAB(CorePartA a, QuestsAndDiscord b) {}

  private record TownAndCounters(
      TownAnalyticsRead.PlayerTownExtras townExtras, StatsStore.PlayerCounters counters) {}

  private record CorePartC(TownAndCounters tc, int spellFoci) {}

  private record CoreProgress(
      WalletBalances balances,
      SkillSnapshot skills,
      TrackStatsRead.PlayerTrackSummary tracks,
      QuestStatsRead.PlayerQuestDetail quests,
      boolean discordLinked,
      TownAnalyticsRead.PlayerTownExtras townExtras,
      StatsStore.PlayerCounters counters,
      int spellFoci) {}

  private record ArenaBundle(
      Map<String, Integer> bestWaves,
      int vaultsClaimed,
      List<StatsWire.SurvivalArenaProgress> survivalProgress) {
    static final ArenaBundle EMPTY = new ArenaBundle(Map.of(), 0, List.of());
  }

  private record TotalsAndExtras(
      Optional<com.shepherdjerred.thestorm.rwf.app.store.StatsStore.Totals> totals,
      RwfAnalyticsRead.PlayerRwfExtras extras) {}

  private record KitsAndBonds(
      List<RwfAnalyticsRead.KitStatsRow> kits,
      List<RwfBotsAnalyticsRead.PlayerBotBondSummary> bonds) {}

  private record RwfBundle(
      Optional<com.shepherdjerred.thestorm.rwf.app.store.StatsStore.Totals> totals,
      RwfAnalyticsRead.PlayerRwfExtras extras,
      List<RwfAnalyticsRead.KitStatsRow> kits,
      List<RwfBotsAnalyticsRead.PlayerBotBondSummary> bonds) {}

  private record HomesAndQol(int homes, QolStatsRead.PlayerQolSummary qol) {}

  private record ShopsAndGates(int shops, int gates) {}

  private record WorldExtrasBundle(
      int homes, QolStatsRead.PlayerQolSummary qol, int chestShops, int stargates) {}

  private record ArenaAndRwf(ArenaBundle arena, RwfBundle rwf) {}

  private record WorldAndVanilla(
      WorldExtrasBundle worldExtras, VanillaPlayerData.SavedPlayerData vanilla) {}

  private record OnlineProgress(CoreProgress core, DetailSlices detail) {}

  private record JourneyAndSkin(Optional<StatsWire.PlayerJourney> journey, StatsStore.Skin skin) {}

  private record WorldVanillaJourney(WorldAndVanilla wv, JourneyAndSkin journeyAndSkin) {}

  private record ArenaRwfWorldVanillaJourney(ArenaAndRwf ar, WorldVanillaJourney wvj) {}

  private record DetailSlices(
      ArenaBundle arena,
      RwfBundle rwf,
      WorldExtrasBundle worldExtras,
      VanillaPlayerData.SavedPlayerData vanilla,
      Optional<StatsWire.PlayerJourney> journey,
      Optional<Instant> firstPlayed,
      StatsStore.Skin skin) {}

  private record OfflineTarget(
      UUID playerUuid, String playerName, Instant capturedAt, TownAffiliation affiliation) {}

  private record SnapshotBuildArgs(
      UUID playerUuid,
      String playerName,
      Instant capturedAt,
      @Nullable String nickname,
      String primaryGroup,
      TownAffiliation affiliation,
      @Nullable Map<String, Integer> tracks,
      @Nullable Integer questsCompleted,
      int equippedStormTier,
      StatsWire.@Nullable PlayerVanillaStatsSnapshot vanillaStats,
      StatsWire.@Nullable PlayerResources resources,
      VanillaPlayerData.AdvancementCounts advancements,
      @Nullable String skinTextureHash) {}
}
