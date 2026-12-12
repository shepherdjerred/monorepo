package com.shepherdjerred.thestorm.titles;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.titles.adapter.db.JooqTitleStore;
import com.shepherdjerred.thestorm.titles.adapter.luckperms.LuckPermsTitleRefresh;
import com.shepherdjerred.thestorm.titles.adapter.paper.TitleRuntime;
import com.shepherdjerred.thestorm.titles.adapter.paper.TitlesPaper;
import com.shepherdjerred.thestorm.titles.app.TitleStore;
import com.shepherdjerred.thestorm.titles.domain.TitlesConfig;
import net.luckperms.api.LuckPermsProvider;
import org.jspecify.annotations.Nullable;

/**
 * Unlockable player chat titles powered by skills, power level, tracks, playtime, advancements,
 * quests, arena milestones, staff permissions (rechecked when LuckPerms recalculates a player), and
 * legacy (OG) status from the returning module's {@code LegacyPlayers}, whose OG title its holders
 * may reword. Records when each title was first held, tells the player about new unlocks, and
 * registers with chat's {@code PrefixRegistry}. Reads {@code titles.yml}.
 */
public final class TitlesModule implements StormModule {

  private @Nullable TitleRuntime runtime;
  private @Nullable LuckPermsTitleRefresh permissionRefresh;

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
    permissionRefresh =
        new LuckPermsTitleRefresh(
            LuckPermsProvider.get().getEventBus(),
            context.plugin(),
            context.scheduler(),
            installed::recheck);
    context.services().require(PlayerResetRegistry.class).register(id(), installed::resetPlayer);
  }

  @Override
  public void disable() {
    if (permissionRefresh != null) {
      permissionRefresh.close();
      permissionRefresh = null;
    }
    if (runtime != null) {
      runtime.stop();
      runtime = null;
    }
  }
}
