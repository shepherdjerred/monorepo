package com.shepherdjerred.thestorm.landmarks;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.landmarks.adapter.config.LandmarkFiles;
import com.shepherdjerred.thestorm.landmarks.adapter.db.JooqLandmarkStore;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.LandmarksPaper;
import com.shepherdjerred.thestorm.skylands.app.SkylandsSpots;
import com.shepherdjerred.thestorm.skylands.app.SkylandsWorld;
import org.jspecify.annotations.Nullable;

/** The events in the Skylands landmarks, and everything found in Skylands. */
public final class LandmarksModule implements StormModule {
  private @Nullable LandmarksPaper paper;

  @Override
  public String id() {
    return "landmarks";
  }

  @Override
  public void enable(ModuleContext context) {
    var files = LandmarkFiles.load(context.dataDirectory());
    context.database().migrate(id(), getClass().getClassLoader());
    var services = context.services();
    var skylands = services.find(SkylandsWorld.class);
    if (skylands.isEmpty() || services.find(SkylandsSpots.class).isEmpty()) {
      services.require(PlayerResetRegistry.class).stateless(id());
      context.logger().info("{}: this Skylands has no landmarks", id());
      return;
    }
    var world = context.plugin().getServer().getWorld(skylands.get().name());
    if (world == null) throw new IllegalStateException("Skylands is not loaded");
    var store = new JooqLandmarkStore(context.database(), world.getUID());
    services.require(PlayerResetRegistry.class).register(id(), store::reset);
    paper = LandmarksPaper.start(context, world, files, store);
  }

  @Override
  public void disable() {
    if (paper != null) paper.stop();
    paper = null;
  }
}
