package com.shepherdjerred.thestorm.skylands.adapter.paper;

import com.shepherdjerred.thestorm.skylands.adapter.paper.isles.IslesGenerator;
import com.shepherdjerred.thestorm.skylands.app.IslesPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsSpots;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsConfig;
import java.util.function.Function;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.generator.ChunkGenerator;
import org.bukkit.plugin.Plugin;

/**
 * What the world is made of.
 *
 * @param generator makes the world's chunks
 * @param spawn the arrival in a world this generator made
 * @param sites what stands where
 */
public record SkylandsTerrain(
    ChunkGenerator generator, Function<World, Location> spawn, Sites sites) {

  /** Every structure of the world, and the named cells in them. */
  public record Sites(SkylandsPlaces places, SkylandsSpots spots) {}

  /** Prepares the terrain {@code config} names. Must run before the world is created. */
  public static SkylandsTerrain of(Plugin plugin, SkylandsConfig config) {
    var generator = IslesGenerator.create(plugin, config.seed());
    var isles = generator.isles();
    return new SkylandsTerrain(
        generator, generator::spawn, new Sites(IslesPlaces.of(isles), SkylandsSpots.of(isles)));
  }
}
