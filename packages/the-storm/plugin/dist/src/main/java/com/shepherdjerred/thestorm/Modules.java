package com.shepherdjerred.thestorm;

import com.shepherdjerred.thestorm.advancements.AdvancementsModule;
import com.shepherdjerred.thestorm.agent.AgentModule;
import com.shepherdjerred.thestorm.arena.ArenaModule;
import com.shepherdjerred.thestorm.chat.ChatModule;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.creative.CreativeModule;
import com.shepherdjerred.thestorm.discord.DiscordModule;
import com.shepherdjerred.thestorm.economy.EconomyModule;
import com.shepherdjerred.thestorm.essentials.EssentialsModule;
import com.shepherdjerred.thestorm.friends.FriendsModule;
import com.shepherdjerred.thestorm.mail.MailModule;
import com.shepherdjerred.thestorm.mechanics.MechanicsModule;
import com.shepherdjerred.thestorm.mechanics.StargatesModule;
import com.shepherdjerred.thestorm.messages.MessagesModule;
import com.shepherdjerred.thestorm.mobs.MobsModule;
import com.shepherdjerred.thestorm.npcs.NpcsModule;
import com.shepherdjerred.thestorm.qol.QolModule;
import com.shepherdjerred.thestorm.quests.QuestsModule;
import com.shepherdjerred.thestorm.reset.ResetModule;
import com.shepherdjerred.thestorm.returning.ReturningModule;
import com.shepherdjerred.thestorm.safety.SafetyModule;
import com.shepherdjerred.thestorm.seasonal.SeasonalModule;
import com.shepherdjerred.thestorm.settings.SettingsModule;
import com.shepherdjerred.thestorm.shards.ShardsModule;
import com.shepherdjerred.thestorm.shops.ShopsModule;
import com.shepherdjerred.thestorm.skills.SkillsModule;
import com.shepherdjerred.thestorm.skygear.SkygearModule;
import com.shepherdjerred.thestorm.skylands.SkylandsModule;
import com.shepherdjerred.thestorm.skyplay.SkyplayModule;
import com.shepherdjerred.thestorm.skytravel.SkytravelModule;
import com.shepherdjerred.thestorm.snd.SndModule;
import com.shepherdjerred.thestorm.sndbots.BattleBotsModule;
import com.shepherdjerred.thestorm.sndbots.SndBotsModule;
import com.shepherdjerred.thestorm.spells.SpellsModule;
import com.shepherdjerred.thestorm.stats.StatsModule;
import com.shepherdjerred.thestorm.tickets.TicketsModule;
import com.shepherdjerred.thestorm.titles.TitlesModule;
import com.shepherdjerred.thestorm.towns.TownsModule;
import com.shepherdjerred.thestorm.tracks.TracksModule;
import com.shepherdjerred.thestorm.voice.VoiceModule;
import com.shepherdjerred.thestorm.war.WarModule;
import com.shepherdjerred.thestorm.world.WorldModule;
import java.util.List;

/**
 * Every module, in enable order. Skylands comes first: it needs no other module, and towns, mobs,
 * travel, world and qol name its generated world in their config. A module comes after every module
 * whose ports it requires: friends needs only core and publishes the Friends port, so it comes
 * right after safety, ahead of chat and every module that looks friends up (towns, creative,
 * essentials, arena, rwf, mail); tracks needs economy; towns (the Protection provider) needs tracks
 * and chat; essentials, shops, mechanics and spells need Protection. Discord reads economy, mail
 * and towns. Returning follows mail and towns, ahead of essentials and titles, which read legacy
 * status. Creative follows towns and seals the recovered plot world. Agent needs tickets and chat,
 * and reads essentials moderation history when that module is on. Quests, arena, rwf (Search and
 * Destroy), skills and seasonal post through discord when it is on, so they come after it; arena
 * and rwf also need economy. Rwfbots provides rwf's bot roster and so comes after rwf. World loads
 * before qol, which teleports into those worlds. Advancements awards milestones the other modules
 * have already saved. Settings reads the registry every module binds while enabling. Stats comes
 * last, sampling sessions and progression across the enabled gameplay modules.
 */
final class Modules {

  private Modules() {}

  static List<StormModule> all() {
    return List.of(
        new SkylandsModule(),
        new EconomyModule(),
        new MessagesModule(),
        new SafetyModule(),
        new FriendsModule(),
        new ChatModule(),
        new MailModule(),
        new TracksModule(),
        new TownsModule(),
        new ReturningModule(),
        new CreativeModule(),
        new DiscordModule(),
        new EssentialsModule(),
        new TicketsModule(
            com.shepherdjerred.thestorm.agent.adapter.db.JooqPlayerReset::eraseRetained),
        new AgentModule(),
        new ShopsModule(),
        new ShardsModule(),
        new MechanicsModule(),
        new StargatesModule(),
        new SpellsModule(),
        new MobsModule(),
        new NpcsModule(),
        new QuestsModule(),
        new ArenaModule(),
        new SndModule(),
        new SndBotsModule(),
        new BattleBotsModule(),
        new WarModule(),
        new SkillsModule(),
        new TitlesModule(),
        new SeasonalModule(),
        new WorldModule(),
        new QolModule(),
        new SkytravelModule(),
        new SkygearModule(),
        new SkyplayModule(),
        new ResetModule(),
        new AdvancementsModule(),
        new VoiceModule(),
        new SettingsModule(),
        new StatsModule());
  }
}
