package com.shepherdjerred.thestorm.spells.domain.geometry;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class PortalOpeningTest {

  @Test
  void opensAFrameWithOptionalCorners() {
    var frame = frame();
    var opening =
        PortalOpening.find(
            new BlockPos(1, 3, 0), pos -> frame.getOrDefault(pos, PortalOpening.Cell.EMPTY));

    assertThat(opening)
        .hasValueSatisfying(found -> {
          assertThat(found.axis()).isEqualTo(PortalOpening.Axis.X);
          assertThat(found.interior())
              .hasSize(6)
              .contains(new BlockPos(1, 1, 0), new BlockPos(2, 3, 0));
        });
  }

  @Test
  void refusesFloodedOrIncompleteFrames() {
    var blocked = frame();
    blocked.put(new BlockPos(2, 2, 0), PortalOpening.Cell.OTHER);
    var missing = frame();
    missing.remove(new BlockPos(0, 2, 0));
    var from = new BlockPos(1, 1, 0);

    assertThat(PortalOpening.find(from, pos -> blocked.getOrDefault(pos, PortalOpening.Cell.EMPTY)))
        .isEmpty();
    assertThat(PortalOpening.find(from, pos -> missing.getOrDefault(pos, PortalOpening.Cell.EMPTY)))
        .isEmpty();
  }

  private static Map<BlockPos, PortalOpening.Cell> frame() {
    var blocks = new HashMap<BlockPos, PortalOpening.Cell>();
    for (var y = 1; y <= 3; y++) {
      blocks.put(new BlockPos(0, y, 0), PortalOpening.Cell.FRAME);
      blocks.put(new BlockPos(3, y, 0), PortalOpening.Cell.FRAME);
    }
    for (var x = 1; x <= 2; x++) {
      blocks.put(new BlockPos(x, 0, 0), PortalOpening.Cell.FRAME);
      blocks.put(new BlockPos(x, 4, 0), PortalOpening.Cell.FRAME);
    }
    return blocks;
  }
}
