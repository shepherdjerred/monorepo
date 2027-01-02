package com.shepherdjerred.thestorm.skylands.adapter.paper.isles;

import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import com.shepherdjerred.thestorm.skylands.domain.isles.Arrival;
import com.shepherdjerred.thestorm.skylands.domain.isles.Isles;
import java.util.List;
import java.util.Random;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.generator.BiomeProvider;
import org.bukkit.generator.BlockPopulator;
import org.bukkit.generator.ChunkGenerator;
import org.bukkit.generator.WorldInfo;
import org.bukkit.plugin.Plugin;

/**
 * Generates the {@code isles-v1} world. Everything is read once, when it is created; after that it
 * never changes, so any number of threads may generate chunks at once. Vanilla adds only animals.
 */
public final class IslesGenerator extends ChunkGenerator {
  private final Isles isles;
  private final IslesBlocks blocks;
  private final Arrival arrival;
  private final BiomeProvider biomes;
  private final BlockPopulator population;

  private IslesGenerator(Isles isles, Server server) {
    this.isles = isles;
    blocks = new IslesBlocks(server);
    arrival = isles.arrival();
    biomes = new IslesBiomes(isles);
    population = new IslesPopulation(isles, new IslesTrees(isles, blocks, server));
  }

  /** Reads the world. Use it before the world is created, and only with a fresh world folder. */
  public static IslesGenerator create(Plugin plugin, long seed) {
    var server = plugin.getServer();
    var isles = IslesResources.read(seed);
    var generator = new IslesGenerator(isles, server);
    server.getPluginManager().registerEvents(new IslesFrost(isles, generator), plugin);
    return generator;
  }

  /** The world this generates, for anything that needs to know where things are. */
  public Isles isles() {
    return isles;
  }

  /** Where new visitors arrive: before the first skyport, looking through it. */
  public Location spawn(World world) {
    var at = arrival.at();
    return new Location(world, at.x() + .5, at.y(), at.z() + .5, arrival.yaw(), 0);
  }

  @Override
  public void generateNoise(WorldInfo info, Random random, int cx, int cz, ChunkData data) {
    isles
        .chunk(cx, cz)
        .each((x, y, z, block) -> data.setBlock(x & 15, y, z & 15, blocks.get(block)));
  }

  @Override
  public BiomeProvider getDefaultBiomeProvider(WorldInfo info) {
    return biomes;
  }

  @Override
  public List<BlockPopulator> getDefaultPopulators(World world) {
    return List.of(population);
  }

  @Override
  public Location getFixedSpawnLocation(World world, Random random) {
    return spawn(world);
  }

  @Override
  public boolean shouldGenerateMobs() {
    return true;
  }
}
