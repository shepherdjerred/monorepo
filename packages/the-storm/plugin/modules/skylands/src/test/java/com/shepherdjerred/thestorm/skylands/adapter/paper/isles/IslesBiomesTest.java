package com.shepherdjerred.thestorm.skylands.adapter.paper.isles;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import org.bukkit.NamespacedKey;
import org.bukkit.WorldCreator;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.world.WorldMock;

final class IslesBiomesTest {
  @BeforeEach
  void start() {
    MockBukkit.mock();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void everyBlockHasTheVanillaBiomeOfThePlan() {
    var world = new WorldMock(WorldCreator.ofKey(NamespacedKey.minecraft("skylands")));
    var isles = IslesResources.read(1731);
    var biomes = new IslesBiomes(isles);

    assertThat(biomes.getBiomes(world)).hasSize(30);
    for (var k = 0; k < 400; k++) {
      var x = k % 20 * 16 - 160;
      var z = k / 20 * 16 - 160;
      assertThat(biomes.getBiome(world, x, 120, z).getKey().getKey())
          .isEqualTo(isles.biome(x, 120, z).key());
    }
  }
}
