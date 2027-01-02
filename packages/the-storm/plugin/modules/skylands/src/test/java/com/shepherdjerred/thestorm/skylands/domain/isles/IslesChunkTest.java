package com.shepherdjerred.thestorm.skylands.domain.isles;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.zip.CRC32;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class IslesChunkTest {
  private static final Isles ISLES = IslesResources.read(1731);

  /**
   * Blocks and checksums taken from the approved prototype, not from this code. Only the
   * beanstalk's are from this code, because the prototype left out most of its pods.
   */
  @ParameterizedTest(name = "{0}")
  @CsvSource({
    "giant-beanstalk, 51, 85, 20644 465255f6",
    "skyport, -2, 5, 11901 8ee3887c",
    "village, -5, -8, 17228 dc793668",
    "great-bridge, -9, -1, 8875 4ee93b19",
    "inverted-keep, -121, -24, 9187 d49b1077",
    "storm-spire, 97, 104, 8897 fc77306e",
    "frozen-titan, -174, -9, 10450 5b1a4030",
    "sky-leviathan, -132, 30, 11445 62db54fc",
    "sunken-library, 129, 0, 2573 13dac059",
    "clockwork-observatory, -30, 150, 9923 70aaffdb",
    "temperate land, -6, -6, 3663 bf1453f0",
    "storm land, 108, 21, 2913 ad60bed2",
    "growth land, -84, 136, 11686 5cc4fac1",
    "ruins land, 168, -27, 4300 d4b37111",
    "frost land, -136, -58, 17664 96c6f373",
    "road, -10, 4, 6884 64acce73",
    "arch, -23, -44, 5937 718c1c45",
    "split isle, 102, 114, 4735 1858e099",
    "world edge, 179, 11, 2898 f4e274a2",
    "spire, -123, -30, 10821 fcf1a79f"
  })
  void matchesTheApprovedWorldBlockForBlock(String place, int cx, int cz, String expected) {
    assertThat(blocks(ISLES.chunk(cx, cz))).as(place).isEqualTo(expected);
  }

  /** Melons are part of the wall of the hollow pod on a beanstalk, and nothing is below some. */
  @Test
  void theHollowPodHasNoHolesInItsWall() {
    var wall = ISLES.chunk(14, 54);
    for (var y = 141; y <= 149; y++) {
      assertThat(wall.get(235, y, 873)).as("height %s", y).isEqualTo(Block.of("melon"));
    }
  }

  @Test
  void chunksDoNotDependOnTheOrderOrTheThreadTheyAreMadeIn() {
    var places = new ArrayList<Long>();
    for (var k = 0; k < 64; k++) places.add(Grid.key(k % 8 - 12, k / 8 - 4));
    var first = new HashMap<Long, BlockChunk>();
    places.forEach(p -> first.put(p, ISLES.chunk(Grid.keyX(p), Grid.keyZ(p))));
    Collections.reverse(places);

    var again = places.parallelStream().map(p -> ISLES.chunk(Grid.keyX(p), Grid.keyZ(p))).toList();

    assertThat(again).isEqualTo(places.stream().map(first::get).toList());
  }

  @Test
  void treesStandOnGroundAndDependOnlyOnTheirChunk() {
    var seen = 0;
    for (var k = 0; k < 100; k++) {
      var trees = ISLES.trees(k % 10 - 5, k / 10 - 5);
      assertThat(ISLES.trees(k % 10 - 5, k / 10 - 5)).isEqualTo(trees);
      seen += trees.size();
      for (var t : trees) {
        assertThat(ISLES.ground().column(t.at().x(), t.at().z()))
            .as("ground under %s", t)
            .anyMatch(s -> s.top() == t.at().y() - 1);
      }
    }
    assertThat(seen).isGreaterThan(50);
  }

  @Test
  void airTakesTheBiomeOfTheNearestGround() {
    var column = ISLES.biomes(0, 0);
    var hub = ISLES.plan().lands().large().getFirst();

    assertThat(hub.biomes).contains(column.at(120));
    assertThat(ISLES.biomes(5000, 5000).at(0).family()).isNotNull();
  }

  private static String blocks(BlockChunk chunk) {
    var sum = new CRC32();
    var count = new int[1];
    chunk.each((x, y, z, block) -> {
      count[0]++;
      var cell = ((y + 64) * 16 + (z & 15)) * 16 + (x & 15);
      sum.update((cell + " " + block.state() + "\n").getBytes(StandardCharsets.UTF_8));
    });
    return count[0] + " " + Long.toHexString(sum.getValue());
  }
}
