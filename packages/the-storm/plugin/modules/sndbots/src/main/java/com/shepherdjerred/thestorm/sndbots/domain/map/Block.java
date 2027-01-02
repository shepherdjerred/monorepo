package com.shepherdjerred.thestorm.sndbots.domain.map;

import java.util.Optional;

/**
 * What one cell holds.
 *
 * @param shape how it is walked on and through
 * @param traits what else there is to it
 * @param halfSteps the quarters of a stair's top only half a block high, as {@link StairQuarters}
 *     bits
 */
public record Block(BlockShape shape, Traits traits, int halfSteps) {

  /**
   * What a block may be whatever its shape.
   *
   * @param opaque whether it hides what is behind it
   * @param slow whether moving through it is a crawl
   * @param waterlogged whether there is water in it, which runs out when it or what is beside it is
   *     broken
   */
  public record Traits(boolean opaque, boolean slow, boolean waterlogged) {}

  public static final Block AIR = new Block(BlockShape.PASSABLE, false, false, 0);
  public static final Block SOLID = new Block(BlockShape.FULL, true, false, 0);
  public static final Block WATER = new Block(BlockShape.LIQUID, false, false, 0);

  /** How many codes there are, not all of them in use. */
  static final int CODES = 1 << Byte.SIZE;

  private static final int OPAQUE = 1 << 4;
  private static final int SLOW = 1 << 5;
  // A stair's half steps take the place of its shape.
  private static final int HALF_STEPS = 1 << 6;
  private static final int WATERLOGGED = 1 << 7;
  private static final int LOW = OPAQUE - 1;
  private static final Block[] BY_CODE = byCode();

  /** One with no water in it. */
  public Block(BlockShape shape, boolean opaque, boolean slow, int halfSteps) {
    this(shape, new Traits(opaque, slow, false), halfSteps);
  }

  public Block {
    if ((halfSteps & ~StairQuarters.ALL) != 0) {
      throw new IllegalArgumentException("no such quarters: " + halfSteps);
    }
    if (halfSteps != 0 && shape != BlockShape.STAIRS) {
      throw new IllegalArgumentException("only stairs have half steps, not " + shape);
    }
  }

  private static Block[] byCode() {
    var blocks = new Block[CODES];
    for (var marks = 0; marks < CODES; marks += OPAQUE) {
      if ((marks & HALF_STEPS) != 0) continue;
      var traits =
          new Traits((marks & OPAQUE) != 0, (marks & SLOW) != 0, (marks & WATERLOGGED) != 0);
      for (var shape : BlockShape.values()) {
        blocks[marks | shape.code()] = new Block(shape, traits, 0);
      }
      for (var half = 1; half <= StairQuarters.ALL; half++) {
        blocks[HALF_STEPS | marks | half] = new Block(BlockShape.STAIRS, traits, half);
      }
    }
    return blocks;
  }

  public boolean opaque() {
    return traits.opaque();
  }

  public boolean slow() {
    return traits.slow();
  }

  public boolean waterlogged() {
    return traits.waterlogged();
  }

  /** The same block under water. */
  public Block soaked() {
    return new Block(shape, new Traits(opaque(), slow(), true), halfSteps);
  }

  /** This block as a byte, to be read without its sign. */
  byte code() {
    var marks = (opaque() ? OPAQUE : 0) | (slow() ? SLOW : 0) | (waterlogged() ? WATERLOGGED : 0);
    return (byte) (marks | (halfSteps == 0 ? shape.code() : HALF_STEPS | (halfSteps & LOW)));
  }

  /** The block whose {@link #code} is {@code code}. */
  static Block of(byte code) {
    return BY_CODE[Byte.toUnsignedInt(code)];
  }

  /** The same, for a code that may be no block's. */
  static Optional<Block> known(byte code) {
    return Optional.ofNullable(BY_CODE[Byte.toUnsignedInt(code)]);
  }
}
