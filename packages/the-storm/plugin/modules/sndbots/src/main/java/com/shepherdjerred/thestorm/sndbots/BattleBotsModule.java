package com.shepherdjerred.thestorm.sndbots;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.sndbots.adapter.citizens.CitizensBodies;
import com.shepherdjerred.thestorm.sndbots.adapter.content.PersonalityFiles;
import com.shepherdjerred.thestorm.sndbots.adapter.content.SndBotsConfig;
import com.shepherdjerred.thestorm.sndbots.adapter.paper.Grounding;
import com.shepherdjerred.thestorm.sndbots.adapter.paper.PaperBattleBots;
import com.shepherdjerred.thestorm.sndbots.adapter.paper.SnapshotCapture;
import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import java.util.Optional;
import org.jspecify.annotations.Nullable;

/**
 * Publishes {@link BattleBots}: Search and Destroy's bots for battles that are not Search and
 * Destroy. It shares {@code sndbots.yml} and the personalities with the sndbots module but needs
 * neither that module nor snd, whose worlds a test server lacks. Keeps nothing about players.
 */
public final class BattleBotsModule implements StormModule {

  private static final String REGISTRY = "battlebots";

  private @Nullable PaperBattleBots bots;

  @Override
  public String id() {
    return "battlebots";
  }

  @Override
  public void enable(ModuleContext context) {
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .stateless(id());
    var citizens = context.plugin().getServer().getPluginManager().getPlugin("Citizens");
    if (citizens == null || !citizens.isEnabled()) {
      throw new IllegalStateException("battlebots needs the Citizens plugin for bot bodies");
    }
    var bodies =
        CitizensBodies.open(
            context.plugin(),
            REGISTRY,
            respawned -> {},
            new SnapshotCapture.Capabilities(
                player -> Optional.empty(), context.time(), Grounding.FOOTPRINT));
    var battles =
        new PaperBattleBots(
            context,
            context.loadConfig("sndbots.yml", SndBotsConfig.class),
            PersonalityFiles.load(context.dataDirectory()),
            bodies);
    bots = battles;
    context.services().provide(BattleBots.class, battles);
  }

  @Override
  public void disable() {
    var current = bots;
    if (current != null) {
      current.close();
      bots = null;
    }
  }
}
