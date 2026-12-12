package com.shepherdjerred.thestorm.world.adapter.paper;

import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.world.app.ListedWorlds;
import com.shepherdjerred.thestorm.world.app.WildWorld;
import com.shepherdjerred.thestorm.world.app.WildWorlds;
import com.shepherdjerred.thestorm.world.domain.WorldConfig;
import com.shepherdjerred.thestorm.world.domain.WorldSpec;
import java.util.ArrayList;
import org.bukkit.GameRules;
import org.bukkit.Server;
import org.bukkit.World;

/** Validates previously provisioned worlds, installs borders and sets the sleep rule. */
public final class WorldPaper {

  private WorldPaper() {}

  /** Validates worlds and borders; {@link #circles} enforces circular borders afterwards. */
  public static WildWorlds install(Server server, WorldConfig config) {
    var loaded = new ArrayList<WildWorld>();
    for (var spec : config.worlds()) {
      var world = requireLoaded(server, spec);
      var spawn = world.getSpawnLocation();
      loaded.add(new WildWorld(world.getName(), spec.rtp(), spawn.getBlockX(), spawn.getBlockZ()));
    }
    for (var spec : config.borders()) {
      var world = server.getWorld(spec.world());
      if (world == null) {
        throw new IllegalStateException("border world " + spec.world() + " must be loaded");
      }
      var spawn = world.getSpawnLocation();
      spec.circle()
          .ifPresent(edge -> {
            if (!edge.contains(spawn.getX(), spawn.getZ())) {
              throw new IllegalStateException(
                  "border world " + spec.world() + " spawn must be inside its circle");
            }
          });
      var border = world.getWorldBorder();
      border.setCenter(spec.centerX(), spec.centerZ());
      border.setSize(spec.size());
    }
    for (var world : server.getWorlds()) {
      if (world.getEnvironment() == World.Environment.NORMAL) {
        world.setGameRule(GameRules.PLAYERS_SLEEPING_PERCENTAGE, config.sleepPercentage());
      }
    }
    return new ListedWorlds(loaded);
  }

  /** The listener that keeps players inside circular borders, when the config has any. */
  public static java.util.Optional<org.bukkit.event.Listener> circles(
      Server server,
      WorldConfig config,
      java.util.concurrent.Executor mainThread,
      ActionBarChannel actionBars) {
    var edges = config.borders().stream().flatMap(spec -> spec.circle().stream()).toList();
    if (edges.isEmpty()) {
      return java.util.Optional.empty();
    }
    return java.util.Optional.of(
        new CircleBorders(edges, mainThread, WallDisplay.paper(server), actionBars));
  }

  private static World requireLoaded(Server server, WorldSpec spec) {
    var world = server.getWorld(spec.name());
    if (world == null) {
      throw new IllegalStateException(
          "world " + spec.name() + " must be provisioned and loaded before TheStorm enables");
    }
    validate(world, spec);
    return world;
  }

  private static void validate(World world, WorldSpec spec) {
    if (world.getEnvironment() != World.Environment.NORMAL) {
      throw new IllegalStateException("loaded world " + spec.name() + " is not a NORMAL world");
    }
  }
}
