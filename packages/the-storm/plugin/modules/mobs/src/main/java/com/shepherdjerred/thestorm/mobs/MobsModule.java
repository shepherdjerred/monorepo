package com.shepherdjerred.thestorm.mobs;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.essentials.app.ActivityFeed;
import com.shepherdjerred.thestorm.mobs.adapter.db.JooqMobProgressionTimeStore;
import com.shepherdjerred.thestorm.mobs.adapter.paper.MobsPaper;
import com.shepherdjerred.thestorm.mobs.app.BeginnerStatus;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.mobs.app.MobProgressionTime;
import com.shepherdjerred.thestorm.mobs.domain.config.MobsConfig;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * Levelled hostile mobs, The Storm's replacement for LevelledMobs: the further from the world spawn
 * (and the deeper, and the fuller the moon) a monster spawns, the higher its level, and the tougher
 * it is and the more it drops. Publishes {@link MobLevels}. Needs land protection from the towns
 * module only when {@code mobs.yml} lists admin regions. Beginner protection needs Essentials'
 * activity and AFK services, enabled first, and publishes {@link BeginnerStatus}. Wilderness
 * progression tracks active playtime independently of the beginner allowance.
 */
public final class MobsModule implements StormModule {

  private @Nullable MobsPaper paper;
  private @Nullable MobProgressionTime progression;

  @Override
  public String id() {
    return "mobs";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("mobs.yml", MobsConfig.class);
    context.database().migrate(id(), getClass().getClassLoader());
    var started =
        MobsPaper.start(
            context,
            config,
            () -> context.services().require(Protection.class),
            this::activeMillis);
    paper = started;
    var activeTime =
        new MobProgressionTime(
            context.time(),
            new JooqMobProgressionTimeStore(context.database()),
            context.services().require(ActivityFeed.class),
            failure ->
                context.logger().error("Could not persist mob progression playtime", failure));
    progression = activeTime;
    context
        .services()
        .require(PlayerResetRegistry.class)
        .register(
            id(),
            player -> started.reset(player).thenCombine(activeTime.reset(player), (_, _) -> null));
    context.services().provide(MobLevels.class, started.levels());
    context.services().provide(BeginnerStatus.class, started.beginnerStatus());
  }

  private long activeMillis(UUID player) {
    return progression == null ? 0 : progression.millis(player);
  }

  @Override
  public void disable() {
    if (progression != null) {
      progression.stop();
      progression = null;
    }
    if (paper != null) {
      paper.stop();
      paper = null;
    }
  }
}
