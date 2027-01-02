package com.shepherdjerred.thestorm.skyplay;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.core.snapshot.SqlSnapshotStore;
import com.shepherdjerred.thestorm.skylands.app.SkylandsWorld;
import com.shepherdjerred.thestorm.skyplay.adapter.db.JooqBestTimeStore;
import com.shepherdjerred.thestorm.skyplay.adapter.paper.RacesPaper;
import com.shepherdjerred.thestorm.skyplay.adapter.paper.SkyFishing;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayConfig;
import org.jspecify.annotations.Nullable;

/**
 * Fishing in the void and glider races in Skylands. Races run without the Skylands world too, so
 * that a racer whose race the server never finished still gets their belongings back.
 */
public final class SkyplayModule implements StormModule {

  private SkyFishing.@Nullable Running fishing;
  private @Nullable RacesPaper races;

  @Override
  public String id() {
    return "skyplay";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("skyplay.json", SkyplayConfig.class);
    context.database().migrate(id(), getClass().getClassLoader());
    var skylands = context.services().find(SkylandsWorld.class);
    skylands.ifPresent(
        world -> fishing = SkyFishing.start(context, config.fishing(), world.name()));
    var opened =
        RacesPaper.start(
            context,
            config.races(),
            skylands.map(SkylandsWorld::name).orElse("skylands"),
            new RacesPaper.Stores(
                new SqlSnapshotStore(context.database(), id()),
                new JooqBestTimeStore(context.database())));
    races = opened;
    context.services().require(PlayerResetRegistry.class).register(id(), opened::reset);
  }

  @Override
  public void disable() {
    if (fishing != null) {
      fishing.stop();
      fishing = null;
    }
    if (races != null) {
      races.stop();
      races = null;
    }
  }
}
