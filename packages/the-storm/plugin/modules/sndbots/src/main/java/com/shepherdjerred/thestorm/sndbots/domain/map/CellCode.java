package com.shepherdjerred.thestorm.sndbots.domain.map;

import java.util.stream.IntStream;

/**
 * One cell as the movement rules see it, packed into the low {@link #BITS} bits of an int: the
 * shape's code, the quarters of its top that are half steps, and a bit for each thing a rule asks.
 */
public final class CellCode {
  /** How many low bits a code uses; a holder may keep its own marks above them. */
  public static final int BITS = 15;

  static final int SHAPE = 15;
  static final int SLOW = 1 << 8;

  /** A body may not be here, for collision or damage. */
  static final int BLOCKS = 1 << 9;

  /** A body may stand on top of this. Never set outside the bounds. */
  static final int STANDABLE = 1 << 10;

  /** Catches a falling body. Set outside the bounds, where a flight ends as against a wall. */
  static final int HOLDS = 1 << 11;

  static final int SWIM = 1 << 12;
  static final int CLIMB = 1 << 13;

  /** A block with water in it, which no movement rule asks about. */
  static final int WATERLOGGED = 1 << 14;

  private static final int HALF_STEPS = 4;

  /** What lies outside the bounds: a wall nobody stands on. */
  public static final int OUTSIDE = BlockShape.FULL.code() | BLOCKS | HOLDS;

  private static final int[] SHAPES = shapes();

  /** By the code of a {@link Block}. */
  private static final int[] BLOCKS_BY_CODE = blocks();

  private CellCode() {}

  private static int[] shapes() {
    var codes = new int[BlockShape.values().length];
    for (var shape : BlockShape.values())
      codes[shape.code()] =
          shape.code()
              | (shape.blocksMovement() ? BLOCKS : 0)
              | (shape.standable() ? STANDABLE | HOLDS : 0)
              | (shape.swim() ? SWIM : 0)
              | (shape.climbable() ? CLIMB : 0);
    return codes;
  }

  private static int[] blocks() {
    return IntStream.range(0, Block.CODES)
        .map(code -> Block.known((byte) code).map(CellCode::of).orElse(OUTSIDE))
        .toArray();
  }

  private static int of(Block block) {
    return SHAPES[block.shape().code()]
        | (block.halfSteps() << HALF_STEPS)
        | (block.slow() ? SLOW : 0)
        | (block.waterlogged() ? WATERLOGGED : 0);
  }

  /** The cell at world coordinates, in or out of the bounds: the quick way. */
  public static int of(Blocks blocks, int x, int y, int z) {
    return blocks.bounds().contains(x, y, z)
        ? BLOCKS_BY_CODE[Byte.toUnsignedInt(blocks.code(x, y, z))]
        : OUTSIDE;
  }

  /** A plain block of {@code shape}. */
  public static int of(BlockShape shape) {
    return SHAPES[shape.code()];
  }

  /** The cell at world coordinates, in or out of the bounds. */
  public static int of(BlockClassification blocks, int x, int y, int z) {
    if (!blocks.bounds().contains(x, y, z)) return OUTSIDE;
    return SHAPES[blocks.shape(x, y, z).code()]
        | (blocks.halfStepQuarters(x, y, z) << HALF_STEPS)
        | (blocks.slowsMovement(x, y, z) ? SLOW : 0)
        | (blocks.waterlogged(x, y, z) ? WATERLOGGED : 0);
  }

  public static boolean blocks(int code) {
    return (code & BLOCKS) != 0;
  }

  public static boolean standable(int code) {
    return (code & STANDABLE) != 0;
  }

  public static boolean swims(int code) {
    return (code & SWIM) != 0;
  }

  public static boolean waterlogged(int code) {
    return (code & WATERLOGGED) != 0;
  }

  public static boolean climbs(int code) {
    return (code & CLIMB) != 0;
  }

  public static boolean is(int code, BlockShape shape) {
    return (code & SHAPE) == shape.code();
  }

  static int halfSteps(int code) {
    return (code >> HALF_STEPS) & StairQuarters.ALL;
  }
}
