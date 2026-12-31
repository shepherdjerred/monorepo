package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.arena.app.ArenaCatalog;
import com.shepherdjerred.thestorm.arena.app.ArenaRecords;
import com.shepherdjerred.thestorm.arena.app.store.ArenaStatsRead;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.CorePlayerNames;
import com.shepherdjerred.thestorm.core.players.RecordedNames;
import com.shepherdjerred.thestorm.creative.app.CreativeStatsRead;
import com.shepherdjerred.thestorm.discord.app.DiscordLinkRead;
import com.shepherdjerred.thestorm.economy.app.EconomyStatsRead;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.essentials.app.EssentialsNameRead;
import com.shepherdjerred.thestorm.essentials.app.store.HomeStore;
import com.shepherdjerred.thestorm.mechanics.app.StargateStatsRead;
import com.shepherdjerred.thestorm.qol.app.QolStatsRead;
import com.shepherdjerred.thestorm.quests.app.QuestStatsRead;
import com.shepherdjerred.thestorm.returning.app.LegacyNameRead;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead;
import com.shepherdjerred.thestorm.shops.app.ShopStatsRead;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.skills.app.SkillStatsRead;
import com.shepherdjerred.thestorm.snd.app.store.SndAnalyticsRead;
import com.shepherdjerred.thestorm.sndbots.app.SndBotsAnalyticsRead;
import com.shepherdjerred.thestorm.spells.app.SpellStatsRead;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead;
import com.shepherdjerred.thestorm.tracks.app.TrackStatsRead;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

/**
 * Pure async off-thread read ports discovered from {@link Services} for gameplay snapshots, domain
 * snapshots, and offline backfill.
 */
public record StatsAnalyticsPorts(
    Optional<Wallets> wallets,
    Optional<EconomyStatsRead> economyStats,
    Optional<ShopStatsRead> shopStats,
    Optional<TownAnalyticsRead> townAnalytics,
    Optional<CreativeStatsRead> creativeStats,
    Optional<StargateStatsRead> stargateStats,
    Optional<QuestStatsRead> questStats,
    Optional<SpellStatsRead> spellStats,
    Optional<SkillLevels> skillLevels,
    Optional<SkillStatsRead> skillStats,
    Optional<TrackStatsRead> trackStats,
    Optional<ArenaCatalog> arenaCatalog,
    Optional<ArenaRecords> arenaRecords,
    Optional<ArenaStatsRead> arenaStats,
    Optional<com.shepherdjerred.thestorm.snd.app.store.StatsStore> rwfStats,
    Optional<SndAnalyticsRead> rwfAnalytics,
    Optional<SndBotsAnalyticsRead> rwfBotsAnalytics,
    Optional<DiscordLinkRead> discordLink,
    Optional<QolStatsRead> qolStats,
    Optional<HomeStore> homeStore,
    Optional<SeasonalStatsRead> seasonalStats,
    List<RecordedNames> nameSources) {

  public static StatsAnalyticsPorts discover(Services services) {
    return new StatsAnalyticsPorts(
        services.find(Wallets.class),
        services.find(EconomyStatsRead.class),
        services.find(ShopStatsRead.class),
        services.find(TownAnalyticsRead.class),
        services.find(CreativeStatsRead.class),
        services.find(StargateStatsRead.class),
        services.find(QuestStatsRead.class),
        services.find(SpellStatsRead.class),
        services.find(SkillLevels.class),
        services.find(SkillStatsRead.class),
        services.find(TrackStatsRead.class),
        services.find(ArenaCatalog.class),
        services.find(ArenaRecords.class),
        services.find(ArenaStatsRead.class),
        services.find(com.shepherdjerred.thestorm.snd.app.store.StatsStore.class),
        services.find(SndAnalyticsRead.class),
        services.find(SndBotsAnalyticsRead.class),
        services.find(DiscordLinkRead.class),
        services.find(QolStatsRead.class),
        services.find(HomeStore.class),
        services.find(SeasonalStatsRead.class),
        nameSources(services));
  }

  /**
   * Stores holding player names. Order matters only between stores that keep no time: live game
   * records before imported shop signs and the archive roster.
   */
  private static List<RecordedNames> nameSources(Services services) {
    var sources = new ArrayList<RecordedNames>();
    services.find(CorePlayerNames.class).ifPresent(sources::add);
    services.find(EssentialsNameRead.class).ifPresent(sources::add);
    services.find(EconomyStatsRead.class).ifPresent(sources::add);
    services.find(ArenaStatsRead.class).ifPresent(sources::add);
    services.find(SkillStatsRead.class).ifPresent(sources::add);
    services.find(SndAnalyticsRead.class).ifPresent(sources::add);
    services.find(ShopStatsRead.class).ifPresent(sources::add);
    services.find(LegacyNameRead.class).ifPresent(sources::add);
    return List.copyOf(sources);
  }
}
