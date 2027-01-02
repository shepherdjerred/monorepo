package com.shepherdjerred.thestorm.skyplay;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.skylands.app.SkylandsWorld;
import com.shepherdjerred.thestorm.skyplay.adapter.paper.SkyFishing;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayConfig;
import org.jspecify.annotations.Nullable;

/** Fishing in the void below Skylands. Without the Skylands world there is nothing to do here. */
public final class SkyplayModule implements StormModule {

  private SkyFishing.@Nullable Running fishing;

  @Override
  public String id() {
    return "skyplay";
  }

  @Override
  public void enable(ModuleContext context) {
    context.services().require(PlayerResetRegistry.class).stateless(id());
    var config = context.loadConfig("skyplay.json", SkyplayConfig.class);
    context
        .services()
        .find(SkylandsWorld.class)
        .ifPresent(world -> fishing = SkyFishing.start(context, config.fishing(), world.name()));
  }

  @Override
  public void disable() {
    if (fishing != null) {
      fishing.stop();
      fishing = null;
    }
  }
}
