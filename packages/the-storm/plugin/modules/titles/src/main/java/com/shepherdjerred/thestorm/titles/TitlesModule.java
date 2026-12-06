package com.shepherdjerred.thestorm.titles;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.titles.adapter.db.JooqTitleStore;
import com.shepherdjerred.thestorm.titles.adapter.paper.TitlesPaper;
import com.shepherdjerred.thestorm.titles.app.TitleStore;

/**
 * Unlockable player chat titles powered by skills, power level, tracks, playtime, advancements,
 * quests, and arena milestones. Registers with chat's {@code PrefixRegistry}.
 */
public final class TitlesModule implements StormModule {

  @Override
  public String id() {
    return "titles";
  }

  @Override
  public void enable(ModuleContext context) {
    context.database().migrate(id(), TitlesModule.class.getClassLoader());
    TitleStore store = new JooqTitleStore(context.database());
    context.services().provide(TitleStore.class, store);
    var runtime = TitlesPaper.install(context, store);
    context.services().require(PlayerResetRegistry.class).register(id(), runtime::resetPlayer);
  }
}
