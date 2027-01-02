package com.shepherdjerred.thestorm.sndbots.domain.map;

import java.util.Optional;

/**
 * What one cell holds.
 *
 * @param shape how it is walked on and through
 * @param opaque whether it hides what is behind it
 * @param slow whether moving through it is a crawl
 * @param halfSteps the quarters of a stair's top only half a block high, as {@link StairQuarters}
 *     bits
 */
public record Block(BlockShape shape, boolean opaque, boolean slow, int halfSteps) {

  public static final Block AIR = new Block(BlockShape.PASSABLE, false, false, 0);
  public static final Block SOLID = new Block(BlockShape.FULL, true, false, 0);
  public static final Block WATER = new Block(BlockShape.LIQUID, false, false, 0);

  private static final int OPAQUE = 1 << 4;
  private static final int SLOW = 1 << 5;
  // A stair's half steps take the place of its shape.
  private static final int HALF_STEPS = 1 << 6;
  private static final int LOW = OPAQUE - 1;
  private static final Block[] BY_CODE = byCode();

  public Block {
    if ((halfSteps & ~StairQuarters.ALL) != 0) {
      throw new IllegalArgumentException("no such quarters: " + halfSteps);
    }
    if (halfSteps != 0 && shape != BlockShape.STAIRS) {
      throw new IllegalArgumentException("only stairs have half steps, not " + shape);
    }
  }

  private static Block[] byCode() {
    var blocks = new Block[2 * HALF_STEPS];
    for (var marks = 0; marks < HALF_STEPS; marks += OPAQUE) {
      var opaque = (marks & OPAQUE) != 0;
      var slow = (marks & SLOW) != 0;
      for (var shape : BlockShape.values()) {
        blocks[marks | shape.code()] = new Block(shape, opaque, slow, 0);
      }
      for (var half = 1; half <= StairQuarters.ALL; half++) {
        blocks[HALF_STEPS | marks | half] = new Block(BlockShape.STAIRS, opaque, slow, half);
      }
    }
    return blocks;
  }

  /** This block as a byte that is never negative. */
  byte code() {
    var marks = (opaque ? OPAQUE : 0) | (slow ? SLOW : 0);
    return (byte) (marks | (halfSteps == 0 ? shape.code() : HALF_STEPS | (halfSteps & LOW)));
  }

  /** The block whose {@link #code} is {@code code}. */
  static Block of(byte code) {
    return BY_CODE[code];
  }

  /** The same, for a code that may be no block's. */
  static Optional<Block> known(byte code) {
    return Optional.ofNullable(BY_CODE[code]);
  }
}
