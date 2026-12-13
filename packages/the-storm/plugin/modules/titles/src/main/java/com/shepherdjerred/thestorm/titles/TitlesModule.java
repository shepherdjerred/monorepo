package com.shepherdjerred.thestorm.titles;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.quests.app.QuestHooks;
import com.shepherdjerred.thestorm.quests.app.TitleAwards;
import com.shepherdjerred.thestorm.titles.adapter.db.JooqTitleStore;
import com.shepherdjerred.thestorm.titles.adapter.luckperms.LuckPermsTitleRefresh;
import com.shepherdjerred.thestorm.titles.adapter.paper.TitleRuntime;
import com.shepherdjerred.thestorm.titles.adapter.paper.TitlesPaper;
import com.shepherdjerred.thestorm.titles.app.TitleGrants;
import com.shepherdjerred.thestorm.titles.app.TitleStore;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleSource;
import com.shepherdjerred.thestorm.titles.domain.TitlesConfig;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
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
    TitleCatalog.configure(Objects.requireNonNull(config.granted()));
    context.database().migrate(id(), TitlesModule.class.getClassLoader());
    TitleStore store = new JooqTitleStore(context.database());
    context.services().provide(TitleStore.class, store);
    var installed = TitlesPaper.install(context, store, config);
    TitleGrants grants =
        new TitleGrants() {
          @Override
          public java.util.concurrent.CompletableFuture<Void> grant(
              java.util.UUID player, String id, java.time.Instant at) {
            return installed.grant(player, id, at);
          }

          @Override
          public java.util.concurrent.CompletableFuture<Void> grantSeasonal(
              java.util.UUID player, String id, String name, java.time.Instant at) {
            return installed.grantSeasonal(player, id, name, at);
          }

          @Override
          public CompletableFuture<Boolean> grant(UUID player, String id, String note) {
            return installed.grantConfigured(player, id, note);
          }

          @Override
          public boolean grantable(String id) {
            return TitleCatalog.byId(id)
                .filter(title -> title.meta().source() == TitleSource.GRANTED)
                .isPresent();
          }

          @Override
          public CompletableFuture<java.util.Set<String>> granted(UUID player) {
            return store.unlocks(player).thenApply(unlocks -> unlocks.keySet());
          }
        };
    context.services().provide(TitleGrants.class, grants);
    context
        .services()
        .find(QuestHooks.class)
        .ifPresent(hooks ->
            hooks.awardTitlesWith(
                new TitleAwards() {
                  @Override
                  public boolean exists(String titleId) {
                    return grants.grantable(titleId);
                  }

                  @Override
                  public CompletableFuture<Boolean> award(
                      UUID player, String titleId, String note) {
                    return grants.grant(player, titleId, note);
                  }
                }));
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
