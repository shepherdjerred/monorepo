package com.shepherdjerred.thestorm.titles;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.titles.adapter.db.JooqTitleStore;
import com.shepherdjerred.thestorm.titles.adapter.paper.TitleRuntime;
import com.shepherdjerred.thestorm.titles.adapter.paper.TitlesPaper;
import com.shepherdjerred.thestorm.titles.app.TitleStore;
import com.shepherdjerred.thestorm.titles.domain.TitlesConfig;
import org.jspecify.annotations.Nullable;

/**
 * Unlockable player chat titles powered by skills, power level, tracks, playtime, advancements,
 * quests, and arena milestones. Records when each title was first held, tells the player about new
 * unlocks, and registers with chat's {@code PrefixRegistry}. Reads {@code titles.yml}.
 */
public final class TitlesModule implements StormModule {

  private @Nullable TitleRuntime runtime;

  @Override
  public String id() {
    return "titles";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("titles.yml", TitlesConfig.class);
    context.database().migrate(id(), TitlesModule.class.getClassLoader());
    TitleStore store = new JooqTitleStore(context.database());
    context.services().provide(TitleStore.class, store);
    var installed = TitlesPaper.install(context, store, config);
    runtime = installed;
    context.services().require(PlayerResetRegistry.class).register(id(), installed::resetPlayer);
  }

  @Override
  public void disable() {
    if (runtime != null) {
      runtime.stop();
      runtime = null;
    }
  }
}
