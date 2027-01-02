package com.shepherdjerred.thestorm.skills.adapter;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import java.nio.file.Path;
import java.time.InstantSource;
import java.util.random.RandomGenerator;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.World;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Common Paper setup for isolated skill tests and cross-module skill tests. */
public final class SkillsTestContext {
  private SkillsTestContext() {}

  public static ModuleContext create(
      Path directory, Services services, InstantSource clock, RandomGenerator random) {
    var plugin = MockBukkit.createMockPlugin("TheStorm");
    var database = StormDatabase.open(directory.resolve("t.db"));
    return new ModuleContext(
        plugin,
        plugin.getLifecycleManager(),
        new PaperScheduler(plugin),
        new DirectComputePool(),
        database,
        services,
        directory,
        clock,
        random,
        plugin.getComponentLogger(),
        ProductAnalytics.disabled());
  }

  public static PlayerMock playerIn(ServerMock server, World world, String name) {
    var player = server.addPlayer(name);
    player.setGameMode(GameMode.SURVIVAL);
    player.teleport(new Location(world, 0.5, 5, 0.5));
    return player;
  }
}
