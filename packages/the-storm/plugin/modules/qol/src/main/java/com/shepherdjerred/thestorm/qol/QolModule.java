package com.shepherdjerred.thestorm.qol;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.essentials.app.AfkStatus;
import com.shepherdjerred.thestorm.essentials.app.TeleportGuards;
import com.shepherdjerred.thestorm.qol.adapter.db.JooqBankStore;
import com.shepherdjerred.thestorm.qol.adapter.db.JooqGraveStore;
import com.shepherdjerred.thestorm.qol.adapter.db.JooqQolStatsRead;
import com.shepherdjerred.thestorm.qol.adapter.db.JooqSortStore;
import com.shepherdjerred.thestorm.qol.adapter.paper.QolPaper;
import com.shepherdjerred.thestorm.qol.adapter.paper.RtpPaper;
import com.shepherdjerred.thestorm.qol.app.CombatStatus;
import com.shepherdjerred.thestorm.qol.app.CombatTracker;
import com.shepherdjerred.thestorm.qol.app.GraveLabelRollout;
import com.shepherdjerred.thestorm.qol.app.GraveRegistry;
import com.shepherdjerred.thestorm.qol.app.QolStatsRead;
import com.shepherdjerred.thestorm.qol.domain.config.QolConfig;
import com.shepherdjerred.thestorm.qol.domain.sort.CategoryFiles;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * Graves, combat tags, the sleep vote and chest sorting: The Storm's replacement for GravesX,
 * CombatLog, Sleeper and ChestSort. Needs essentials (teleport guards, AFK status) and land
 * protection from the towns module, both enabled first. Publishes {@link CombatStatus}.
 */
public final class QolModule implements StormModule {

  /** Server-wide rollout decisions evaluate as no particular player. */
  private static final UUID SYSTEM_ACTOR = new UUID(0L, 0L);

  private @Nullable QolPaper paper;

  @Override
  public String id() {
    return "qol";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("qol.yml", QolConfig.class);
    var categories = CategoryFiles.load(context.dataDirectory().resolve("qol/sort"));
    context.database().migrate(id(), getClass().getClassLoader());
    var services = context.services();
    var combat = new CombatTracker(context.time(), config.combat().tagFor());
    var graves = new GraveRegistry();
    var reset = new com.shepherdjerred.thestorm.qol.adapter.db.JooqPlayerReset(context.database());
    var gameplay = services.require(ManagedGameplay.class);
    GraveLabelRollout labels = () -> gameplay.enabled(ManagedGameplay.GRAVE_LABELS, SYSTEM_ACTOR);
    var app =
        new QolPaper.App(
            new JooqGraveStore(context.database()),
            graves,
            combat,
            services.require(Protection.class),
            services.require(TeleportGuards.class),
            services.require(AfkStatus.class),
            services.require(SealedWorlds.class),
            new JooqBankStore(context.database()),
            new JooqSortStore(context.database()),
            labels);
    var installed = QolPaper.start(context, config, app, categories);
    paper = installed;
    services
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(
            id(),
            player ->
                reset
                    .reset(player)
                    .thenRunAsync(
                        () -> {
                          installed.resetGraveLabels(player);
                          graves.reset(player);
                          installed.resetBanks(player);
                        },
                        context.scheduler().mainThread()));
    RtpPaper.install(
        context,
        new com.shepherdjerred.thestorm.qol.adapter.db.JooqQolStore(context.database()),
        context.loadConfig("rtp.yml", com.shepherdjerred.thestorm.qol.domain.QolConfig.class),
        context.loadConfig(
            "travel.yml", com.shepherdjerred.thestorm.qol.domain.travel.TravelConfig.class));
    services.provide(CombatStatus.class, combat);
    services.provide(QolStatsRead.class, new JooqQolStatsRead(context.database()));
  }

  @Override
  public void disable() {
    if (paper != null) {
      paper.stop();
      paper = null;
    }
  }
}
