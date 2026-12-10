package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaEvents;
import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Nicknames;
import com.shepherdjerred.thestorm.core.towns.TownDirectory;
import com.shepherdjerred.thestorm.core.world.SpawnTown;
import com.shepherdjerred.thestorm.essentials.app.ActivityFeed;
import com.shepherdjerred.thestorm.essentials.app.AfkStatus;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.quests.app.QuestCompletions;
import com.shepherdjerred.thestorm.rwf.app.MatchEvents;
import com.shepherdjerred.thestorm.rwf.app.RwfCareers;
import com.shepherdjerred.thestorm.shards.app.ShardUpgrades;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.stats.app.StatsAnalyticsPorts;
import com.shepherdjerred.thestorm.towns.app.TownMembership;
import com.shepherdjerred.thestorm.towns.app.TownRead;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import java.util.Optional;

/** Optional sibling module ports discovered from {@link Services} without hard coupling. */
public record StatsPaperPorts(
    Optional<AfkStatus> afkStatus,
    Optional<ActivityFeed> activityFeed,
    Optional<ArenaPresence> arenaPresence,
    Optional<ArenaEvents> arenaEvents,
    Optional<TownRead> townRead,
    Optional<TownMembership> townMembership,
    Optional<TownDirectory> townDirectory,
    Optional<TrackLevels> trackLevels,
    Optional<QuestCompletions> questCompletions,
    Optional<Nicknames> nicknames,
    Optional<MobLevels> mobLevels,
    Optional<StormShards> stormShards,
    Optional<ShardUpgrades> shardUpgrades,
    Optional<SpellCasts> spellCasts,
    Optional<MatchEvents> matchEvents,
    Optional<RwfCareers> rwfCareers,
    Optional<SpawnTown> spawnTown,
    StatsAnalyticsPorts analytics) {

  public static StatsPaperPorts discover(Services services) {
    return new StatsPaperPorts(
        services.find(AfkStatus.class),
        services.find(ActivityFeed.class),
        services.find(ArenaPresence.class),
        services.find(ArenaEvents.class),
        services.find(TownRead.class),
        services.find(TownMembership.class),
        services.find(TownDirectory.class),
        services.find(TrackLevels.class),
        services.find(QuestCompletions.class),
        services.find(Nicknames.class),
        services.find(MobLevels.class),
        services.find(StormShards.class),
        services.find(ShardUpgrades.class),
        services.find(SpellCasts.class),
        services.find(MatchEvents.class),
        services.find(RwfCareers.class),
        services.find(SpawnTown.class),
        StatsAnalyticsPorts.discover(services));
  }
}
