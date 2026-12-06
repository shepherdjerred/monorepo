package com.shepherdjerred.thestorm.skills;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.skills.adapter.db.JooqSkillLevels;
import com.shepherdjerred.thestorm.skills.adapter.db.JooqSkillStatsRead;
import com.shepherdjerred.thestorm.skills.adapter.discord.SkillDiscordPosts;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillsPaper;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.skills.app.SkillSignals;
import com.shepherdjerred.thestorm.skills.app.SkillStatsRead;
import com.shepherdjerred.thestorm.skills.domain.SkillsConfig;

/**
 * Eleven retro skills with persistent 1–1000 progression and a power-level ranking. When the
 * discord module is on, level milestones are announced there.
 */
public final class SkillsModule implements StormModule {

  @Override
  public String id() {
    return "skills";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("skills.yml", SkillsConfig.class);
    context.database().migrate(id(), SkillsModule.class.getClassLoader());
    var store = new JooqSkillLevels(context.database());
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(id(), store::reset);
    SkillLevels levels = store;
    context.services().provide(SkillLevels.class, levels);
    context.services().provide(SkillStatsRead.class, new JooqSkillStatsRead(context.database()));
    var signals = new SkillSignals();
    var server = context.plugin().getServer();
    context
        .services()
        .find(DiscordRelay.class)
        .map(relay -> new SkillDiscordPosts(relay, server, context.logger()))
        .ifPresent(posts -> signals.subscribe(posts::accept));
    context.services().provide(SkillSignals.class, signals);
    SkillsPaper.install(context, levels, config, signals::publish);
  }
}
