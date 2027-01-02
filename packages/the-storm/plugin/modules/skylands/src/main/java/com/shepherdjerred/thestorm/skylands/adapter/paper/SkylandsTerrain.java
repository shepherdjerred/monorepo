package com.shepherdjerred.thestorm.skylands.adapter.paper;

import com.shepherdjerred.thestorm.skylands.adapter.paper.isles.IslesGenerator;
import com.shepherdjerred.thestorm.skylands.app.IslesPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsAssets;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsSpots;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsConfig;
import java.util.Optional;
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
 * @param vanillaStructures whether Paper adds its own structures, such as mineshafts
 * @param sites what stands where, for a format that knows
 */
public record SkylandsTerrain(
    ChunkGenerator generator,
    Function<World, Location> spawn,
    boolean vanillaStructures,
    Optional<Sites> sites) {

  /** Every structure of a world, and the named cells in them. */
  public record Sites(SkylandsPlaces places, SkylandsSpots spots) {}

  /** Prepares the terrain {@code config} names. Must run before the world is created. */
  public static SkylandsTerrain of(Plugin plugin, SkylandsConfig config, SkylandsAssets assets) {
    return switch (config.terrain()) {
      case LAYERED -> {
        var generator =
            LayeredSkylandsGenerator.create(plugin, config.world(), config.seed(), assets);
        yield new SkylandsTerrain(generator, generator::spawnLocation, true, Optional.empty());
      }
      case ISLES -> {
        var generator = IslesGenerator.create(plugin, config.seed());
        var isles = generator.isles();
        var sites = new Sites(IslesPlaces.of(isles), SkylandsSpots.of(isles));
        yield new SkylandsTerrain(generator, generator::spawn, false, Optional.of(sites));
      }
    };
  }
}
