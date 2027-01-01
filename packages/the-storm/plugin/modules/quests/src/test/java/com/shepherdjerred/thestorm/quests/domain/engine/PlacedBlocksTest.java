package com.shepherdjerred.thestorm.quests.domain.engine;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Block;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Entry;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Move;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Position;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

final class PlacedBlocksTest {

  @Test
  void aPlacedBlockOnlySuppressesTheFirstBreakOfItsMaterial() {
    var blocks = new PlacedBlocks(2, List.of());
    var stone = block(1, "STONE");
    assertThat(blocks.breakBlock(stone, 0).mined()).isTrue();
    blocks.place(List.of(stone), 10);
    assertThat(blocks.breakBlock(stone, 0).mined()).isFalse();
    assertThat(blocks.breakBlock(stone, 0).mined()).isTrue();
    blocks.place(List.of(stone), 10);
    var replaced = blocks.breakBlock(block(1, "DIAMOND_ORE"), 0);
    assertThat(replaced.mined()).isTrue();
    assertThat(replaced.change().removed()).containsExactly(stone.position());
  }

  @Test
  void keepsOnlyTheMostRecentPositionsAndUsesAnExclusiveExpiry() {
    var blocks = new PlacedBlocks(2, List.of());
    var first = block(1, "STONE");
    var second = block(2, "STONE");
    var third = block(3, "STONE");
    blocks.place(List.of(first, second), 10);
    assertThat(blocks.place(List.of(third), 11).removed()).containsExactly(first.position());
    assertThat(blocks.breakBlock(first, 9).mined()).isTrue();
    assertThat(blocks.breakBlock(second, 9).mined()).isFalse();
    assertThat(blocks.breakBlock(third, 11).mined()).isTrue();
    assertThatThrownBy(() -> new PlacedBlocks(0, List.of()))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @ParameterizedTest
  @ValueSource(ints = {-1, 1})
  void movementReadsAllSourcesBeforeClearingOverlappingPositions(int delta) {
    var placed = block(0, "IRON_ORE");
    var natural = block(delta, "STONE");
    var destroyed = block(2 * delta, "TORCH");
    var placedDestination = block(delta, "IRON_ORE");
    var blocks = new PlacedBlocks(4, List.of(new Entry(placed, 10), new Entry(destroyed, 20)));

    var change =
        blocks.move(
            List.of(new Move(placed, natural.position()), new Move(natural, destroyed.position())),
            List.of(destroyed.position()),
            5);

    assertThat(change.removed()).containsExactlyInAnyOrder(placed.position(), destroyed.position());
    assertThat(change.stored()).containsExactly(new Entry(placedDestination, 10));
    assertThat(blocks.breakBlock(placed, 5).mined()).isTrue();
    assertThat(blocks.breakBlock(block(2 * delta, "STONE"), 5).mined()).isTrue();
    assertThat(blocks.expire(9).removed()).isEmpty();
    assertThat(blocks.expire(10).removed()).containsExactly(placedDestination.position());
    assertThat(blocks.breakBlock(placedDestination, 10).mined()).isTrue();
  }

  private static Block block(int x, String material) {
    return new Block(new Position("overworld", x, 64, 0), material);
  }
}
