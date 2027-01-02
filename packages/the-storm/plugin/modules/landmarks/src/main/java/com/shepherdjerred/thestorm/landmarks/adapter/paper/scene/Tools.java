package com.shepherdjerred.thestorm.landmarks.adapter.paper.scene;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksConfig;
import com.shepherdjerred.thestorm.mobs.app.PlaceLevels;
import org.bukkit.World;

/** What every event needs from the server. */
public record Tools(ModuleContext context, World world, LandmarksConfig config, EventMobs mobs) {

  public static Tools of(ModuleContext context, World world, LandmarksConfig config) {
    var levels = context.services().require(PlaceLevels.class);
    return new Tools(context, world, config, new EventMobs(world, levels));
  }
}
