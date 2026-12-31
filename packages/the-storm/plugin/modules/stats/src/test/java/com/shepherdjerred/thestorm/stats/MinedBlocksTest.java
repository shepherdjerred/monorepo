package com.shepherdjerred.thestorm.stats;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.stats.domain.MinedBlocks;
import java.io.IOException;
import java.util.Map;
import java.util.Objects;
import org.bukkit.Material;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

final class MinedBlocksTest {

  @Test
  void everyListedTypeIsABlock() {
    assertThat(MinedBlocks.LISTED)
        .allSatisfy(key ->
            assertThat(
                    Objects.requireNonNull(Material.matchMaterial("minecraft:" + key), key)
                        .isBlock())
                .as(key)
                .isTrue());
  }

  @Test
  void theListAndOtherFitOnePlayersLimit() throws IOException {
    var limit =
        IngestFixtures.readContract(JsonMapper.builder().build()).get("maxMinedTypes").asInt();

    assertThat(MinedBlocks.LISTED).doesNotContain(MinedBlocks.OTHER);
    assertThat(MinedBlocks.LISTED.size() + 1).isLessThanOrEqualTo(limit);
  }

  @Test
  void unlistedTypesAreCountedTogetherSoTotalsStillAddUp() {
    assertThat(MinedBlocks.grouped(Map.of("stone", 7L, "oak_stairs", 2L, "bookshelf", 3L)))
        .isEqualTo(Map.of("stone", 7L, MinedBlocks.OTHER, 5L));
  }
}
