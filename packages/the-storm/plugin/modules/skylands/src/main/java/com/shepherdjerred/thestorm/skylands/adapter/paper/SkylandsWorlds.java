package com.shepherdjerred.thestorm.skylands.adapter.paper;

import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsConfig;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;
import org.bukkit.GameRules;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.WorldCreator;
import org.bukkit.plugin.Plugin;

/** Startup lifecycle for the skylands world, which this module alone creates and loads. */
public final class SkylandsWorlds {

  private SkylandsWorlds() {}

  /** A world that loaded, and what stands where in it when its format knows. */
  public record Opened(World world, Optional<SkylandsPlaces> places) {}

  /**
   * Creates or loads the world, or leaves it absent. A fault in this one world must not stop the
   * server, so it is logged and the world stays closed until the next start.
   *
   * @param terrain prepares the generator; its faults count as the world's
   */
  public static Optional<Opened> open(
      Plugin plugin, SkylandsConfig config, Supplier<SkylandsTerrain> terrain) {
    // Runs here and now. The future only catches what the work throws, whatever it is.
    return CompletableFuture.supplyAsync(() -> install(plugin, config, terrain), Runnable::run)
        .handle((opened, fault) -> {
          if (fault == null) return Optional.of(opened);
          plugin.getComponentLogger().error("Skylands stays closed: it could not be loaded", fault);
          unload(plugin.getServer(), config.world());
          return Optional.<Opened>empty();
        })
        .getNow(Optional.empty());
  }

  /** A world whose checks failed may already be loaded. Nothing was changed in it, or saved. */
  private static void unload(Server server, String name) {
    var world = server.getWorld(name);
    if (world != null && !server.unloadWorld(world, false)) {
      throw new IllegalStateException("The faulty world " + name + " could not be unloaded");
    }
  }

  /**
   * Creates or loads the world before worlds tick. The image's pre-start guard must approve its
   * saved generation identity first. Nothing else (Multiverse or bukkit.yml) may load this world
   * before the module.
   */
  private static Opened install(
      Plugin plugin, SkylandsConfig config, Supplier<SkylandsTerrain> source) {
    var server = plugin.getServer();
    if (!server.isPrimaryThread()) {
      throw new IllegalStateException("Skylands world creation requires the primary server thread");
    }
    if (server.getWorld(config.world()) != null) {
      throw new IllegalStateException(
          "World "
              + config.world()
              + " was loaded before the skylands module; only TheStorm may load it");
    }
    if (server.isTickingWorlds()) {
      throw new IllegalStateException("Skylands world creation must run before worlds tick");
    }
    // The terrain registers its structure policy before WorldCreator can generate chunks.
    var terrain = source.get();
    var world = create(server, config, terrain);
    placeSpawn(world, terrain.spawn().apply(world));
    return new Opened(world, terrain.places());
  }

  private static World create(Server server, SkylandsConfig config, SkylandsTerrain terrain) {
    var generator = terrain.generator();
    var key = NamespacedKey.minecraft(config.world());
    var world =
        server.createWorld(
            WorldCreator.ofKey(key)
                .environment(World.Environment.NORMAL)
                .seed(config.seed())
                .generator(generator)
                .generateStructures(terrain.vanillaStructures()));
    if (world == null) {
      throw new IllegalStateException("Paper could not create or load the skylands world " + key);
    }
    if (!world.getName().equals(config.world()) || !world.getKey().equals(key)) {
      throw new IllegalStateException("Skylands world identity does not match " + key);
    }
    if (!generator.equals(world.getGenerator())) {
      throw new IllegalStateException("Skylands world " + key + " is not using its generator");
    }
    if (world.getSeed() != config.seed()) {
      throw new IllegalStateException(
          "Skylands world "
              + key
              + " has seed "
              + world.getSeed()
              + " but skylands.json declares "
              + config.seed());
    }
    if (world.getMinHeight() != SkylandsConfig.MIN_Y
        || world.getMaxHeight() != SkylandsConfig.MAX_Y) {
      throw new IllegalStateException("Skylands world " + key + " is not overworld height");
    }
    return world;
  }

  /** Keep the selected shelf instead of jumping to the highest island in its column. */
  private static void placeSpawn(World world, Location spawn) {
    var x = spawn.getBlockX();
    var y = spawn.getBlockY();
    var z = spawn.getBlockZ();
    var feet = world.getBlockAt(x, y, z);
    var head = world.getBlockAt(x, y + 1, z);
    if (!world.getBlockAt(x, y - 1, z).getType().isSolid()
        || !feet.isPassable()
        || feet.isLiquid()
        || !head.isPassable()
        || head.isLiquid()) {
      throw new IllegalStateException(
          "Skylands has no safe generated spawn at " + spawn.toVector());
    }
    world.setSpawnLocation(spawn);
    world.setGameRule(GameRules.RESPAWN_RADIUS, 0);
  }
}
