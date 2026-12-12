package com.shepherdjerred.thestorm.skills.adapter.integrations;

import com.shepherdjerred.thestorm.arena.app.ArenaEvents;
import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.towns.TownDirectory;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.mobs.app.BeginnerStatus;
import com.shepherdjerred.thestorm.mobs.app.BeginnerXpBonus;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.quests.app.QuestHooks;
import com.shepherdjerred.thestorm.rwf.app.RwfCareers;
import com.shepherdjerred.thestorm.shards.app.ShardUpgrades;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.skills.app.SkillSignals;
import com.shepherdjerred.thestorm.skills.app.XpBoostRegistry;
import com.shepherdjerred.thestorm.skills.app.XpBoosts;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import com.shepherdjerred.thestorm.towns.app.LandRead;
import com.shepherdjerred.thestorm.towns.app.TownMembership;
import com.shepherdjerred.thestorm.towns.app.TownRead;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;

/**
 * Installs all optional cross-module hooks for {@code skills}. Every upstream service is looked up
 * via {@code context.services().find(...)} so {@code skills} degrades cleanly when any sibling
 * module is disabled.
 */
public final class SkillIntegrations {

  private SkillIntegrations() {}

  public static void install(ModuleContext context, SkillRuntime runtime, SkillSignals signals) {
    var services = context.services();
    var boosts = new XpBoostRegistry();
    services.provide(XpBoosts.class, boosts);
    var multipliers =
        new XpMultipliers(
            runtime.config().multipliers(),
            runtime,
            new XpMultipliers.Ports(
                services.find(MobLevels.class),
                services.find(LandRead.class),
                services.find(TrackLevels.class),
                services.find(BeginnerStatus.class),
                services.find(ArenaPresence.class)),
            boosts);
    runtime.addXpMultiplier(multipliers);
    services.provide(XpMultipliers.class, multipliers);
    if (services.find(BeginnerStatus.class).isPresent()) {
      services.provide(
          BeginnerXpBonus.class,
          new BeginnerXpBonus(
              runtime.config().multipliers().beginnerBonus(),
              XpMultipliers.BEGINNER_MAX_SKILL_LEVEL));
    }

    var townRankings =
        new TownSkillRankings(
            runtime,
            services.require(SkillLevels.class),
            new TownSkillRankings.Ports(
                services.find(Protection.class),
                services.find(TownRead.class),
                services.find(TownMembership.class),
                services.find(TownDirectory.class)));
    services.provide(TownSkillRankings.class, townRankings);

    services
        .find(QuestHooks.class)
        .ifPresent(hooks -> new QuestSkillBridge(runtime, signals, hooks));

    new CompetitiveBridge(
        runtime,
        new CompetitiveBridge.Ports(
            services.find(ArenaPresence.class),
            services.find(ArenaEvents.class),
            services.find(RwfCareers.class)));

    new ArcaneShardBridge(
        runtime,
        new ArcaneShardBridge.Ports(
            services.find(SpellCasts.class),
            services.find(SpellScrolls.class),
            services.find(ShardUpgrades.class),
            services.find(StormShards.class)));

    var economyBridge =
        new EconomyBridge(services.find(Wallets.class), services.find(MoneyFormatter.class));
    services.provide(EconomyBridge.class, economyBridge);
  }
}
