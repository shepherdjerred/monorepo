package com.shepherdjerred.thestorm.advancements;

import com.shepherdjerred.thestorm.advancements.adapter.db.JourneyStore;
import com.shepherdjerred.thestorm.advancements.adapter.paper.AdvancementAwarder;
import com.shepherdjerred.thestorm.advancements.adapter.paper.AdvancementFeeds;
import com.shepherdjerred.thestorm.advancements.adapter.paper.FeedSources;
import com.shepherdjerred.thestorm.advancements.adapter.paper.MonsterMilestones;
import com.shepherdjerred.thestorm.advancements.adapter.paper.SkylandsFeed;
import com.shepherdjerred.thestorm.arena.app.ArenaCatalog;
import com.shepherdjerred.thestorm.arena.app.ArenaEvents;
import com.shepherdjerred.thestorm.arena.app.ArenaRecords;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.creative.app.CreativeClaims;
import com.shepherdjerred.thestorm.creative.app.CreativeStatsRead;
import com.shepherdjerred.thestorm.essentials.app.HomeSignals;
import com.shepherdjerred.thestorm.essentials.app.store.HomeStore;
import com.shepherdjerred.thestorm.mechanics.app.StargateMilestones;
import com.shepherdjerred.thestorm.mechanics.app.StargateStatsRead;
import com.shepherdjerred.thestorm.mobs.app.FairMobKills;
import com.shepherdjerred.thestorm.quests.app.QuestAchievements;
import com.shepherdjerred.thestorm.quests.app.QuestCompletions;
import com.shepherdjerred.thestorm.shards.app.ShardUpgrades;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.skills.app.SkillSignals;
import com.shepherdjerred.thestorm.skylands.app.SkylandsProgress;
import com.shepherdjerred.thestorm.snd.app.SndCareers;
import com.shepherdjerred.thestorm.snd.app.store.StatsStore;
import com.shepherdjerred.thestorm.spells.app.FocusReceipts;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.towns.app.LockSaves;
import com.shepherdjerred.thestorm.towns.app.TownMilestones;
import com.shepherdjerred.thestorm.towns.app.TownRead;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import com.shepherdjerred.thestorm.tracks.app.TrackSignals;

/**
 * Server milestones as advancements. A new one toasts and is announced in chat and on Discord.
 * Milestones already reached are filled in without that announcement. {@code /quests} remains the
 * journal.
 */
public final class AdvancementsModule implements StormModule {

  @Override
  public String id() {
    return "advancements";
  }

  @Override
  public void enable(ModuleContext context) {
    context.database().migrate(id(), getClass().getClassLoader());
    var journeys = new JourneyStore(context.database());
    context.services().require(PlayerResetRegistry.class).register(id(), journeys::reset);
    var server = context.plugin().getServer();
    var awarder = new AdvancementAwarder(server);
    awarder.requireInstalled();
    server.getPluginManager().registerEvents(awarder, context.plugin());
    var services = context.services();
    new MonsterMilestones(context, awarder, services.require(FairMobKills.class));
    new SkylandsFeed(context, awarder, journeys, services.require(SkylandsProgress.class));
    new AdvancementFeeds(
            context.plugin(),
            server,
            context.scheduler().mainThread(),
            new FeedSources(
                context.logger(),
                awarder,
                journeys,
                services.require(QuestCompletions.class),
                services.require(QuestAchievements.class),
                services.require(CreativeClaims.class),
                services.require(CreativeStatsRead.class),
                services.require(StargateMilestones.class),
                services.require(StargateStatsRead.class),
                services.require(TownMilestones.class),
                services.require(TownRead.class),
                services.require(ShardUpgrades.class),
                services.require(StormShards.class),
                services.require(TrackSignals.class),
                services.require(TrackLevels.class),
                services.require(SkillSignals.class),
                services.require(SkillLevels.class),
                services.require(ArenaEvents.class),
                services.require(ArenaRecords.class),
                services.require(ArenaCatalog.class),
                services.require(SpellCasts.class),
                services.require(FocusReceipts.class),
                services.require(SndCareers.class),
                services.require(StatsStore.class),
                services.require(HomeSignals.class),
                services.require(HomeStore.class),
                services.require(LockSaves.class),
                services.require(com.shepherdjerred.thestorm.shops.app.ShopStatsRead.class),
                services.require(com.shepherdjerred.thestorm.shops.app.ShopSignals.class),
                services.require(com.shepherdjerred.thestorm.mechanics.app.MechanicActions.class),
                services.require(com.shepherdjerred.thestorm.qol.app.QolActions.class)))
        .start();
  }
}
