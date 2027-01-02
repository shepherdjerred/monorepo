package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.Optional;

/**
 * Blocks that change: what each cell of a cuboid is made of now, as far as walking, seeing and
 * shooting care. A map baked from one is a photograph of it, and stays as it was when the blocks
 * change afterwards. Cells outside the bounds are empty. Not safe to change on one thread while
 * another reads.
 */
public final class BlockGrid implements BlockClassification {

  private static final int OPAQUE = 1 << 4;
  private static final int SLOW = 1 << 5;
  private static final BlockShape[] SHAPES = shapes();

  private final GridBounds bounds;
  private final byte[] shapes;
  private final byte[] marks;
  private long revision;

  /**
   * What one cell holds.
   *
   * @param shape how it is walked on and through
   * @param opaque whether it hides what is behind it
   * @param slow whether moving through it is a crawl
   * @param halfSteps the quarters of its top only half a block high, as {@link StairQuarters} bits
   */
  public record Block(BlockShape shape, boolean opaque, boolean slow, int halfSteps) {

    public static final Block AIR = new Block(BlockShape.PASSABLE, false, false, 0);
    public static final Block SOLID = new Block(BlockShape.FULL, true, false, 0);
    public static final Block WATER = new Block(BlockShape.LIQUID, false, false, 0);

    public Block {
      if ((halfSteps & ~StairQuarters.ALL) != 0) {
        throw new IllegalArgumentException("no such quarters: " + halfSteps);
      }
    }
  }

  /** Empty space over {@code bounds}. */
  public BlockGrid(GridBounds bounds) {
    this(bounds, new byte[bounds.volume()], new byte[bounds.volume()]);
    java.util.Arrays.fill(shapes, BlockShape.PASSABLE.code());
  }

  private BlockGrid(GridBounds bounds, byte[] shapes, byte[] marks) {
    this.bounds = bounds;
    this.shapes = shapes;
    this.marks = marks;
  }

  private static BlockShape[] shapes() {
    var byCode = new BlockShape[BlockShape.values().length];
    for (var shape : BlockShape.values()) byCode[shape.code()] = shape;
    return byCode;
  }

  /** The same blocks, changing separately from here on. */
  public BlockGrid copy() {
    return new BlockGrid(bounds, shapes.clone(), marks.clone());
  }

  /** Puts {@code block} at {@code cell}; says whether that changed anything. */
  public boolean set(BlockPos cell, Block block) {
    var index = bounds.index(cell);
    var mark =
        (byte) (block.halfSteps() | (block.opaque() ? OPAQUE : 0) | (block.slow() ? SLOW : 0));
    if (shapes[index] == block.shape().code() && marks[index] == mark) return false;
    shapes[index] = block.shape().code();
    marks[index] = mark;
    revision++;
    return true;
  }

  /** What is at {@code cell}; nothing outside the bounds. */
  public Block at(BlockPos cell) {
    if (!bounds.contains(cell)) return Block.AIR;
    var index = bounds.index(cell);
    var mark = marks[index];
    return new Block(
        SHAPES[shapes[index]], (mark & OPAQUE) != 0, (mark & SLOW) != 0, mark & StairQuarters.ALL);
  }

  /** The shape at {@code cell}, passable outside the bounds. */
  public BlockShape shape(BlockPos cell) {
    return bounds.contains(cell) ? SHAPES[shapes[bounds.index(cell)]] : BlockShape.PASSABLE;
  }

  /** How many changes have been made, to tell whether anything worked out earlier still holds. */
  public long revision() {
    return revision;
  }

  /** The first block on the way from {@code from} to {@code to} that stops {@code layer}. */
  public Optional<BlockPos> raycast(Vec3 from, Vec3 to, VoxelGrid.Layer layer) {
    var walker = new RayWalker(from, to);
    do {
      var cell = new BlockPos(walker.x, walker.y, walker.z);
      if (blocks(cell, layer)) return Optional.of(cell);
    } while (walker.advance());
    return Optional.empty();
  }

  private boolean blocks(BlockPos cell, VoxelGrid.Layer layer) {
    if (!bounds.contains(cell)) return false;
    return switch (layer) {
      case MOVEMENT -> shape(cell).blocksMovement();
      case PROJECTILE -> shape(cell).blocksProjectile();
      case SIGHT -> (marks[bounds.index(cell)] & OPAQUE) != 0;
    };
  }

  @Override
  public GridBounds bounds() {
    return bounds;
  }

  @Override
  public BlockShape shape(int x, int y, int z) {
    return SHAPES[shapes[bounds.index(x, y, z)]];
  }

  @Override
  public boolean blocksSight(int x, int y, int z) {
    return (marks[bounds.index(x, y, z)] & OPAQUE) != 0;
  }

  @Override
  public int halfStepQuarters(int x, int y, int z) {
    return marks[bounds.index(x, y, z)] & StairQuarters.ALL;
  }

  @Override
  public boolean slowsMovement(int x, int y, int z) {
    return (marks[bounds.index(x, y, z)] & SLOW) != 0;
  }
}
