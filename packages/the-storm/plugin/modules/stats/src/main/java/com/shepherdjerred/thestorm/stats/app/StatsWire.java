package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.stats.app.SeasonalWire.Snapshot;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Canonical wire DTOs matching {@code packages/storm-stats/contracts/ingest-v1.json}. */
public final class StatsWire {

  public static final int SCHEMA_VERSION = 3;
  public static final int MAX_EVENTS_PER_BATCH = 200;
  public static final int MAX_PLAYER_SNAPSHOTS_PER_BATCH = 100;
  public static final int MAX_PROTECTION_DENIAL_ROWS = 256;

  private StatsWire() {}

  public record IngestBatch(
      int schemaVersion,
      String batchId,
      String serverName,
      String sentAt,
      List<Object> events,
      List<PlayerGameplaySnapshot> playerSnapshots,
      @Nullable ServerSnapshot serverSnapshot,
      @Nullable DomainSnapshots domainSnapshots) {
    public IngestBatch {
      events = List.copyOf(events);
      playerSnapshots = List.copyOf(playerSnapshots);
    }
  }

  public sealed interface IngestEvent
      permits AdvancementUnlockedEvent,
          ArenaRunCompletedEvent,
          CombatWireEvent,
          ConnectionBounceEvent,
          RwfMatchCompletedEvent,
          SessionEndedEvent,
          SessionIntervalEvent,
          SessionStartedEvent,
          ShardUpgradeEvent,
          StaffEvidenceEvent,
          StaffModerationEvent,
          StaffSafetyResetEvent,
          StaffMiningEvent,
          StaffEvidenceChunkEvent,
          StaffModerationChunkEvent,
          StaffModerationResetEvent,
          StaffStandingEvent,
          StaffStandingResetEvent,
          StaffMiningResetEvent,
          WorldChangeEvent,
          ProtectionDenialsEvent {
    String type();

    String eventId();

    String occurredAt();
  }

  public record StaffEvidenceEvent(
      String type,
      String eventId,
      String occurredAt,
      long sourceSequence,
      String playerUuid,
      String playerName,
      String source,
      String surface,
      String audience,
      String text,
      String outcome,
      String details,
      String objectRef)
      implements IngestEvent {}

  public record StaffModerationEvent(
      String type,
      String eventId,
      String occurredAt,
      long sourceSequence,
      String playerUuid,
      String source,
      String action,
      @Nullable String actorUuid,
      String actorName,
      String reason,
      @Nullable String expiresAt)
      implements IngestEvent {}

  public record StaffModerationResetEvent(
      String type,
      String eventId,
      String occurredAt,
      long sourceSequence,
      String playerUuid,
      String source)
      implements IngestEvent {}

  public record StaffStandingEvent(
      String type,
      String eventId,
      String occurredAt,
      long sourceSequence,
      String playerUuid,
      @Nullable Boolean banned,
      @Nullable String banExpiresAt,
      @Nullable Boolean muted,
      @Nullable String muteExpiresAt)
      implements IngestEvent {}

  public record StaffStandingResetEvent(
      String type, String eventId, String occurredAt, long sourceSequence, String playerUuid)
      implements IngestEvent {}

  public record StaffMiningResetEvent(
      String type, String eventId, String occurredAt, long sourceSequence, String playerUuid)
      implements IngestEvent {}

  public record StaffSafetyResetEvent(
      String type, String eventId, String occurredAt, long sourceSequence, String playerUuid)
      implements IngestEvent {}

  public record StaffMiningEvent(
      String type,
      String eventId,
      String occurredAt,
      long sourceSequence,
      String playerUuid,
      String playerName,
      String world,
      String windowStart,
      int diamondOre,
      int otherBlocks,
      long activeMs,
      int placedOreExcluded)
      implements IngestEvent {}

  public record StaffEvidenceChunkEvent(
      String type,
      String eventId,
      String occurredAt,
      long sourceSequence,
      String evidenceId,
      String playerUuid,
      int chunkIndex,
      int chunkCount,
      String data)
      implements IngestEvent {}

  public record StaffModerationChunkEvent(
      String type,
      String eventId,
      String occurredAt,
      long sourceSequence,
      String recordId,
      String playerUuid,
      String source,
      @Nullable String actorUuid,
      String actorName,
      String action,
      @Nullable String expiresAt,
      int chunkIndex,
      int chunkCount,
      String data)
      implements IngestEvent {}

  public record SessionStartedEvent(
      String type,
      String eventId,
      String occurredAt,
      String sessionId,
      String playerUuid,
      String playerName,
      String firstSeenAt,
      String platform,
      String clientVersion,
      @Nullable String clientBrand,
      @Nullable String joinAddress,
      @Nullable String countryCode,
      @Nullable String countryName)
      implements IngestEvent {}

  public record SessionIntervalEvent(
      String type,
      String eventId,
      String occurredAt,
      String intervalEnd,
      String sessionId,
      String playerUuid,
      String playerName,
      String world,
      String mode,
      long connectedMs,
      long activeMs,
      @Nullable Integer pingMs)
      implements IngestEvent {}

  public record SessionEndedEvent(
      String type,
      String eventId,
      String occurredAt,
      String sessionId,
      String playerUuid,
      String playerName,
      String startedAt,
      long connectedMs,
      long activeMs,
      String endReason,
      @Nullable Integer pingMinMs,
      @Nullable Integer pingAvgMs,
      @Nullable Integer pingMaxMs)
      implements IngestEvent {}

  public record CombatWireEvent(
      String type,
      String eventId,
      String occurredAt,
      @Nullable String sessionId,
      String combatKind,
      @Nullable String killerUuid,
      @Nullable String killerName,
      @Nullable String victimUuid,
      @Nullable String victimName,
      @Nullable String mobType,
      String weapon,
      String world,
      @Nullable Integer mobLevel)
      implements IngestEvent {}

  public record ConnectionBounceEvent(
      String type,
      String eventId,
      String occurredAt,
      @Nullable String playerUuid,
      String playerName,
      String category,
      String reason,
      @Nullable String joinAddress,
      @Nullable String kickCause,
      @Nullable BounceContext context)
      implements IngestEvent {}

  /** Where a kicked player was and what preceded the kick; null for login-stage bounces. */
  public record BounceContext(
      String platform,
      @Nullable String clientVersion,
      @Nullable String clientBrand,
      @Nullable Integer pingMs,
      String world,
      double x,
      double y,
      double z,
      @Nullable String lastTeleport,
      @Nullable String evidence) {
    public static final int MAX_LABEL_LENGTH = 64;
    public static final int MAX_TELEPORT_LENGTH = 160;
    public static final int MAX_EVIDENCE_LENGTH = 480;

    public BounceContext {
      if (!Double.isFinite(x) || !Double.isFinite(y) || !Double.isFinite(z)) {
        throw new IllegalArgumentException("bounce context position must be finite");
      }
      if (pingMs != null && pingMs < 0) {
        throw new IllegalArgumentException("bounce context ping must be non-negative");
      }
      world = world.isBlank() ? "unknown" : WireText.bounded(world, MAX_LABEL_LENGTH);
      clientVersion = WireText.optional(clientVersion, MAX_LABEL_LENGTH);
      clientBrand = WireText.optional(clientBrand, MAX_LABEL_LENGTH);
      lastTeleport = WireText.optional(lastTeleport, MAX_TELEPORT_LENGTH);
      evidence = WireText.optional(evidence, MAX_EVIDENCE_LENGTH);
    }
  }

  public record RwfMatchPlayer(
      String uuid,
      String name,
      String team,
      String kit,
      String outcome,
      int kills,
      int deaths,
      int assists,
      int damageDealt,
      int damageTaken,
      int arms,
      int defuses,
      int explosions,
      int streaksEarned,
      int abilityUses,
      int shotsFired,
      int shotsHit,
      int steaks,
      long timeAliveMs,
      long creditsPaid) {}

  public record RwfMatchCompletedEvent(
      String type,
      String eventId,
      String occurredAt,
      String matchId,
      String mapId,
      String startedAt,
      String endedAt,
      long durationMs,
      @Nullable String winnerTeam,
      @Nullable String endReason,
      int humansCount,
      int botsCount,
      List<RwfMatchPlayer> players)
      implements IngestEvent {
    public RwfMatchCompletedEvent {
      players = List.copyOf(players);
    }
  }

  public record ArenaRunPlayer(
      String uuid,
      String name,
      @Nullable String arenaClass,
      int kills,
      int deaths,
      long crystalsEarned,
      int vaultsClaimed,
      long survivalXp) {}

  public record ArenaRunCompletedEvent(
      String type,
      String eventId,
      String occurredAt,
      String runId,
      String arenaId,
      String mode,
      String startedAt,
      String endedAt,
      int wavesCleared,
      boolean victory,
      int ominousTier,
      List<ArenaRunPlayer> players)
      implements IngestEvent {
    public ArenaRunCompletedEvent {
      players = List.copyOf(players);
    }
  }

  /**
   * One completed world change of a human. {@code netherOrigin} is the overworld the player entered
   * the shared Nether from, as saved at the moment of the change; {@code anomaly} is non-null
   * exactly when {@code unexpected}.
   */
  public record WorldChangeEvent(
      String type,
      String eventId,
      String occurredAt,
      String playerUuid,
      String playerName,
      String fromWorld,
      String toWorld,
      String cause,
      @Nullable String route,
      @Nullable String netherOrigin,
      boolean unexpected,
      @Nullable String anomaly)
      implements IngestEvent {}

  /** One aggregated protection refusal count. */
  public record ProtectionDenialRow(String action, String reason, String land, long count) {}

  /** Protection refusals counted between {@code windowStart} and {@code occurredAt}. */
  public record ProtectionDenialsEvent(
      String type,
      String eventId,
      String occurredAt,
      String windowStart,
      List<ProtectionDenialRow> denials)
      implements IngestEvent {
    public ProtectionDenialsEvent {
      if (denials.isEmpty() || denials.size() > MAX_PROTECTION_DENIAL_ROWS) {
        throw new IllegalArgumentException(
            "protection denials must hold 1.." + MAX_PROTECTION_DENIAL_ROWS + " rows");
      }
      denials = List.copyOf(denials);
    }
  }

  public record ShardUpgradeEvent(
      String type,
      String eventId,
      String occurredAt,
      String playerUuid,
      String playerName,
      String itemMaterial,
      int fromTier,
      int toTier,
      String outcome,
      int shardsSpent,
      String world)
      implements IngestEvent {}

  public record AdvancementUnlockedEvent(
      String type,
      String eventId,
      String occurredAt,
      String playerUuid,
      String playerName,
      String advancementKey,
      String namespace,
      String tab,
      String title)
      implements IngestEvent {}

  public record PlayerProgressionSnapshot(
      Map<String, Long> skillXp,
      @Nullable String primaryTrack,
      int highestStormTier,
      boolean discordLinked,
      boolean pvpOptIn,
      long questPoints,
      int questCollections,
      Map<String, Long> questReputations,
      int dailyBountiesCompleted,
      int weeklyBountiesCompleted,
      int spellCastsTotal,
      int spellsUnlocked,
      int spellFociCount,
      Map<String, Integer> spellCastBreakdown,
      int advancementsStormCount,
      int advancementsVanillaCount,
      Map<String, Integer> advancementsByTab,
      int highestMobLevelSlain) {
    public PlayerProgressionSnapshot {
      skillXp = Map.copyOf(skillXp);
      questReputations = Map.copyOf(questReputations);
      spellCastBreakdown = Map.copyOf(spellCastBreakdown);
      advancementsByTab = Map.copyOf(advancementsByTab);
    }
  }

  public record PlayerRwfKit(
      String kit,
      int matches,
      int wins,
      int losses,
      int kills,
      int assists,
      int deaths,
      int bestStreak,
      long timeMs) {}

  public record PlayerBotBond(
      String personalityId,
      String botName,
      int level,
      int points,
      int matchesTogether,
      int winsTogether,
      int matchesAgainst,
      int clutchSaves,
      int coObjectives) {}

  public record PlayerRwfDetailSnapshot(
      int assists,
      int suicides,
      int winStreak,
      int bestWinStreak,
      int bestKillstreak,
      long timeMs,
      int steaks,
      int arms,
      int defuses,
      int explosions,
      long damageDealt,
      int shotsFired,
      int shotsHit,
      int kitsOwned,
      List<PlayerRwfKit> kitStats,
      List<PlayerBotBond> topBonds) {
    public PlayerRwfDetailSnapshot {
      kitStats = List.copyOf(kitStats);
      topBonds = List.copyOf(topBonds);
    }
  }

  public record SurvivalArenaProgress(
      String arenaId, int runs, long xp, @Nullable String bestEvent) {}

  public record PlayerArenaDetailSnapshot(
      int runs,
      int victories,
      int vaultsClaimed,
      @Nullable String favoriteClass,
      List<SurvivalArenaProgress> survivalProgress) {
    public PlayerArenaDetailSnapshot {
      survivalProgress = List.copyOf(survivalProgress);
    }
  }

  public record PlayerVanillaStatsSnapshot(
      long blocksMined,
      long oresMined,
      long blocksPlaced,
      long itemsCrafted,
      long distanceWalkCm,
      long distanceSprintCm,
      long distanceBoatCm,
      long distanceElytraCm,
      long distanceHorseCm,
      long damageDealt,
      long damageTaken,
      long damageBlocked,
      long timeSinceDeathTicks,
      long mobKillsVanilla,
      Map<String, Long> bossesSlain,
      long raidsWon,
      long fishCaught,
      long animalsBred,
      long villagerTrades,
      long chestsOpened,
      long playTicks) {
    public PlayerVanillaStatsSnapshot {
      bossesSlain = Map.copyOf(bossesSlain);
    }
  }

  public record PlayerWorldExtrasSnapshot(
      int homesCount,
      int gravesCreated,
      int gravesRecovered,
      int gravesExpired,
      int depositBanksCount,
      int chestShopsOwned,
      int marketParcelsOwned,
      int stargateCount) {}

  /**
   * Lifetime early-game resource counts from vanilla statistics; see {@code
   * stats.domain.ResourceGroups} for the exact keys behind each field.
   */
  public record PlayerResources(
      long food,
      long logs,
      long craftingTables,
      long cobblestone,
      long stonePickaxes,
      long coal,
      long iron,
      long ironSmelted,
      long ironPickaxes,
      long diamonds,
      long bedSleeps,
      long interactions) {}

  /**
   * Spawn Town departure. Present only for players this server has observed since it began tracking
   * departures; {@code leftSpawnAt} stays null until they are first seen outside Spawn Town.
   */
  public record PlayerJourney(@Nullable String leftSpawnAt) {}

  /**
   * One player's gameplay snapshot. {@code skinTextureHash} is the last path segment of the
   * player's Mojang skin texture URL (lowercase hex); null means no custom skin is known (default
   * skin, profile not resolved, or a Bedrock player without a skin).
   */
  public record PlayerGameplaySnapshot(
      String playerUuid,
      String playerName,
      String capturedAt,
      @Nullable String nickname,
      String primaryGroup,
      long crystals,
      long rwfCredits,
      @Nullable String townName,
      @Nullable String townKind,
      @Nullable String townRole,
      int townClaims,
      int powerLevel,
      @Nullable String topSkill,
      int topSkillLevel,
      Map<String, Integer> skills,
      @Nullable Map<String, Integer> tracks,
      @Nullable Integer questsCompleted,
      Map<String, Integer> arenaBestWaves,
      int rwfMatches,
      int rwfWins,
      int rwfLosses,
      int rwfKills,
      int rwfDeaths,
      @Nullable PlayerProgressionSnapshot progression,
      @Nullable PlayerRwfDetailSnapshot rwfDetail,
      @Nullable PlayerArenaDetailSnapshot arenaDetail,
      @Nullable PlayerVanillaStatsSnapshot vanillaStats,
      @Nullable PlayerWorldExtrasSnapshot worldExtras,
      @Nullable PlayerResources resources,
      @Nullable PlayerJourney journey,
      @Nullable String firstPlayedAt,
      @Nullable String skinTextureHash) {
    public PlayerGameplaySnapshot {
      skills = Map.copyOf(skills);
      tracks = tracks == null ? null : Map.copyOf(tracks);
      arenaBestWaves = Map.copyOf(arenaBestWaves);
    }
  }

  public record OnlinePlayerSummary(
      String uuid,
      String name,
      String mode,
      String world,
      boolean afk,
      @Nullable Integer pingMs,
      String sessionStartedAt) {}

  public record TownSummarySnapshot(
      String name,
      int members,
      int claims,
      String kind,
      int governorLevel,
      long treasury,
      @Nullable String createdAt,
      @Nullable String ownerName,
      @Nullable String homeWorld,
      @Nullable Integer homeX,
      @Nullable Integer homeZ,
      int activeLeases,
      int stargates) {}

  public record WorldHealthSnapshot(
      String world,
      int players,
      int loadedChunks,
      int entities,
      long dayTime,
      boolean raining,
      boolean thundering,
      @Nullable Integer simulationDistance,
      @Nullable Integer monsterCap,
      @Nullable Integer animalCap) {}

  public record ServerHealthSnapshot(
      double tps1m,
      double tps5m,
      double tps15m,
      double msptAvg,
      double msptP95,
      double msptMax,
      int heapUsedMb,
      int heapMaxMb,
      int activeBots,
      int activeRwfMatches,
      int activeArenaRuns,
      boolean windmillRaining,
      boolean windmillThundering,
      int moonPhase,
      List<WorldHealthSnapshot> worlds,
      @Nullable Integer simulationLevel,
      @Nullable Integer simulationDistance,
      @Nullable Integer monsterCap,
      @Nullable Integer animalCap) {
    public ServerHealthSnapshot {
      worlds = List.copyOf(worlds);
    }
  }

  public record EconomyFlowSnapshot(
      String day, String reason, long inflows, long outflows, long net) {}

  public record EconomySummarySnapshot(
      long totalPlayerCrystals,
      long totalTownCrystals,
      long totalRwfCredits,
      int activeChestShops,
      List<EconomyFlowSnapshot> dailyFlows) {
    public EconomySummarySnapshot {
      dailyFlows = List.copyOf(dailyFlows);
    }
  }

  public record ServerSnapshot(
      String capturedAt,
      List<OnlinePlayerSummary> onlinePlayers,
      int maxPlayers,
      int townsCount,
      List<TownSummarySnapshot> towns,
      @Nullable ServerHealthSnapshot health,
      @Nullable EconomySummarySnapshot economy) {
    public ServerSnapshot {
      onlinePlayers = List.copyOf(onlinePlayers);
      towns = List.copyOf(towns);
    }
  }

  public record ShopMarketItem(
      String material,
      int trades,
      long quantity,
      long volume,
      long avgPrice,
      int buyCount,
      int sellCount) {}

  public record ShopMerchant(String uuid, String name, int shopsCount, int trades, long revenue) {}

  public record ShopMarketSnapshot(
      int windowDays,
      int activeChestShops,
      int totalTrades,
      long totalVolume,
      List<ShopMarketItem> topItems,
      List<ShopMerchant> topMerchants) {
    public ShopMarketSnapshot {
      topItems = List.copyOf(topItems);
      topMerchants = List.copyOf(topMerchants);
    }
  }

  public record CreativePlotSnapshot(
      int plotX,
      int plotZ,
      String ownerUuid,
      String ownerName,
      @Nullable String name,
      @Nullable String description,
      String biome,
      int worldX,
      int worldZ,
      double avgRating,
      int ratingCount,
      int trustedCount) {}

  public record StargateNetworkSnapshot(
      String name,
      String kind,
      @Nullable String ownerName,
      @Nullable String townName,
      int gateCount) {}

  public record RwfBotSnapshot(
      String personalityId,
      String displayName,
      int matches,
      int wins,
      int kills,
      int deaths,
      int plants,
      int defuses,
      double mu,
      double sigma) {}

  public record RwfMapSnapshot(
      String mapId,
      int matches,
      int redWins,
      int blueWins,
      int draws,
      long avgDurationMs,
      int totalKills,
      int totalArms,
      int totalDefuses) {}

  public record DomainSnapshots(
      String capturedAt,
      @Nullable ShopMarketSnapshot shopMarket,
      List<CreativePlotSnapshot> creativePlots,
      List<StargateNetworkSnapshot> stargateNetworks,
      List<RwfBotSnapshot> rwfBots,
      List<RwfMapSnapshot> rwfMaps,
      @Nullable Snapshot seasonal) {
    public DomainSnapshots {
      creativePlots = List.copyOf(creativePlots);
      stargateNetworks = List.copyOf(stargateNetworks);
      rwfBots = List.copyOf(rwfBots);
      rwfMaps = List.copyOf(rwfMaps);
    }
  }
}
