package com.shepherdjerred.thestorm.mechanics;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.world.ReplacedWorldData;
import com.shepherdjerred.thestorm.mechanics.adapter.db.JooqStargateStatsRead;
import com.shepherdjerred.thestorm.mechanics.adapter.db.ReplacedWorldGates;
import com.shepherdjerred.thestorm.mechanics.adapter.paper.StargatesPaper;
import com.shepherdjerred.thestorm.mechanics.adapter.remote.FlagsStargatesGate;
import com.shepherdjerred.thestorm.mechanics.app.StargateMilestones;
import com.shepherdjerred.thestorm.mechanics.app.StargateStatsRead;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateConfig;
import java.net.URI;
import org.bukkit.World;
import org.jspecify.annotations.Nullable;

/** Player-built Stargates, installed after tracks, towns, creative and essentials. */
public final class StargatesModule implements StormModule {
  private @Nullable StargatesPaper paper;

  @Override
  public String id() {
    return "stargates";
  }

  @Override
  public void enable(ModuleContext context) {
    context.services().provide(StargateMilestones.class, new StargateMilestones());
    var config = context.loadConfig("stargates.yml", StargateConfig.class);
    context.database().migrate("mechanics", getClass().getClassLoader());
    // Before the gates are read, so that the ones of a replaced world are never known.
    ReplacedWorldData.clear(
        context,
        id(),
        ReplacedWorldGates.outside(
            context.plugin().getServer().getWorlds().stream().map(World::getUID).toList()));
    context
        .services()
        .provide(StargateStatsRead.class, new JooqStargateStatsRead(context.database()));
    var base = System.getenv("FLAGS_URL");
    var deployment = System.getenv("FLAGS_DEPLOYMENT");
    FlagsStargatesGate gate = null;
    if (base != null && !base.isBlank() && deployment != null && !deployment.isBlank()) {
      gate = new FlagsStargatesGate(URI.create(base), deployment);
    }
    paper = StargatesPaper.start(context, config, gate);
  }

  @Override
  public void disable() {
    if (paper != null) {
      paper.stop();
      paper = null;
    }
  }
}
