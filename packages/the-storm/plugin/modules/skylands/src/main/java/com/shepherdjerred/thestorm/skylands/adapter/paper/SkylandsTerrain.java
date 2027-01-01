package com.shepherdjerred.thestorm.skylands.adapter.paper;

import com.shepherdjerred.thestorm.skylands.app.SkylandsAssets;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsConfig;
import java.util.function.Function;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.generator.ChunkGenerator;
import org.bukkit.plugin.Plugin;

/**
 * What one world format brings: its generator, and where that generator puts arriving players.
 *
 * @param generator makes the world's chunks
 * @param spawn the arrival in a world this generator made
 */
public record SkylandsTerrain(ChunkGenerator generator, Function<World, Location> spawn) {

  /** Prepares the terrain {@code config} names. Must run before the world is created. */
  public static SkylandsTerrain of(Plugin plugin, SkylandsConfig config, SkylandsAssets assets) {
    return switch (config.terrain()) {
      case LAYERED -> {
        var generator =
            LayeredSkylandsGenerator.create(plugin, config.world(), config.seed(), assets);
        yield new SkylandsTerrain(generator, generator::spawnLocation);
      }
      // IslesGenerator.create(plugin, config.seed()) and its spawn(World) go here.
      case ISLES ->
          throw new IllegalStateException("this build has no generator for " + config.format());
    };
  }
}
