package com.shepherdjerred.thestorm.skylands.adapter.paper.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome;
import com.shepherdjerred.thestorm.skylands.domain.isles.Isles;
import io.papermc.paper.registry.RegistryAccess;
import io.papermc.paper.registry.RegistryKey;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Biome;
import org.bukkit.generator.BiomeProvider;
import org.bukkit.generator.WorldInfo;

/** The vanilla biome of any block. */
final class IslesBiomes extends BiomeProvider {
  private final Isles isles;
  private final Map<IsleBiome, Biome> biomes = new EnumMap<>(IsleBiome.class);

  IslesBiomes(Isles isles) {
    this.isles = isles;
    var registry = RegistryAccess.registryAccess().getRegistry(RegistryKey.BIOME);
    for (var biome : IsleBiome.values()) {
      biomes.put(biome, registry.getOrThrow(NamespacedKey.minecraft(biome.key())));
    }
  }

  @Override
  public Biome getBiome(WorldInfo info, int x, int y, int z) {
    return Objects.requireNonNull(biomes.get(isles.biome(x, y, z)));
  }

  @Override
  public List<Biome> getBiomes(WorldInfo info) {
    return List.copyOf(biomes.values());
  }
}
