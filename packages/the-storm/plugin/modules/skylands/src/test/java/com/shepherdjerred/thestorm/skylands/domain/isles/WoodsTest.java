package com.shepherdjerred.thestorm.skylands.domain.isles;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import java.util.List;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

final class WoodsTest {
  private static final Isles ISLES = IslesResources.read(1731);

  private static List<TreeSpot> trees() {
    return IntStream.range(0, 400)
        .boxed()
        .flatMap(k -> ISLES.trees(k % 20 - 10, k / 20 - 10).stream())
        .toList();
  }

  private static double away(TreeSpot a, TreeSpot b) {
    return Math.hypot(a.at().x() - b.at().x(), a.at().z() - b.at().z());
  }

  @Test
  void aTreeWithoutRoomMayMoveAFewStepsInItsOwnBiome() {
    var moved = 0;
    for (var tree : trees()) {
      for (var spare : ISLES.spares(tree)) {
        moved++;
        assertThat(spare.type()).isEqualTo(tree.type());
        assertThat(spare.biome()).isEqualTo(tree.biome());
        assertThat(away(spare, tree)).isBetween(1.0, 9.0);
        assertThat(Math.abs(spare.at().y() - tree.at().y())).isLessThanOrEqualTo(6);
      }
    }
    assertThat(moved).isPositive();
  }

  @Test
  void theNearestOtherPlacesComeFirst() {
    for (var tree : trees()) {
      assertThat(ISLES.spares(tree))
          .isSortedAccordingTo((a, b) -> Double.compare(away(a, tree), away(b, tree)))
          .hasSizeLessThanOrEqualTo(12);
    }
  }

  /** A tree on a high island has less room above it than is cleared for the others. */
  @Test
  void clearingForATreeStaysInsideTheWorld() {
    var high = ISLES.trees(10, 150).stream().filter(t -> t.at().y() == 281).findAny().orElseThrow();
    assertThat(high.at()).isEqualTo(new Spot(161, 281, 2405));
    assertThat(high.top()).isEqualTo(BlockChunk.HIGH - 1);
    for (var tree : trees()) {
      assertThat(tree.top()).isBetween(tree.at().y() + tree.height(), BlockChunk.HIGH - 1);
      assertThat(tree.at().y() - 7).isGreaterThanOrEqualTo(BlockChunk.LOW);
    }
  }
}
