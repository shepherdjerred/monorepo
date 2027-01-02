package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.List;
import java.util.random.RandomGenerator;

/**
 * Tall, open random worlds all over the map, full of water that hangs in the air: long leaps down
 * into it end within a rounding error of its edge, which small worlds hardly ever show.
 */
final class TallWorlds {
  private static final int SIDE = 14;
  private static final int HEIGHT = 26;

  /** What half the slabs of a world are made of, by the draw; the rest are solid. */
  private static final List<BlockShape> OF =
      List.of(BlockShape.SLAB_BOTTOM, BlockShape.LIQUID, BlockShape.SLAB_TOP);

  private static final List<BlockShape> SHAPES = List.of(BlockShape.values());
  private static final List<StairQuarters.Facing> FACINGS = List.of(StairQuarters.Facing.values());

  private final RandomGenerator random;
  private final TestBlocks blocks;

  private TallWorlds(RandomGenerator random) {
    this.random = random;
    var origin =
        new BlockPos(
            random.nextInt(5000) - 2500, random.nextInt(100) - 60, random.nextInt(5000) - 2500);
    blocks = new TestBlocks(new GridBounds(origin, SIDE, HEIGHT, SIDE));
  }

  static TestBlocks world(RandomGenerator random) {
    var world = new TallWorlds(random);
    var slabs = 6 + random.nextInt(25);
    for (var slab = 0; slab < slabs; slab++) world.slab();
    // Drawn again for each, as the worlds the digests were taken of were.
    for (var odd = 0; odd < random.nextInt(150); odd++) world.odd();
    return world.blocks;
  }

  private void slab() {
    var x = random.nextInt(SIDE);
    var y = random.nextInt(HEIGHT - 1);
    var z = random.nextInt(SIDE);
    var sizeX = 1 + random.nextInt(8);
    var sizeZ = 1 + random.nextInt(8);
    var kind = random.nextInt(8);
    var shape =
        kind < OF.size()
            ? OF.get(kind)
            : kind == OF.size() ? SHAPES.get(random.nextInt(12)) : BlockShape.FULL;
    var thick = random.nextInt(4) == 0 ? 1 + random.nextInt(8) : 1;
    var origin = blocks.bounds().origin();
    var high =
        new BlockPos(
            Math.min(SIDE, x + sizeX) - 1,
            Math.min(HEIGHT, y + thick) - 1,
            Math.min(SIDE, z + sizeZ) - 1);
    blocks.fill(origin.offset(x, y, z), origin.offset(high.x(), high.y(), high.z()), shape);
  }

  private void odd() {
    var cell =
        blocks
            .bounds()
            .origin()
            .offset(random.nextInt(SIDE), random.nextInt(HEIGHT), random.nextInt(SIDE));
    if (random.nextInt(6) == 0) blocks.cobweb(cell);
    else if (random.nextInt(4) == 0) blocks.stair(cell, FACINGS.get(random.nextInt(4)));
    else blocks.set(cell, SHAPES.get(random.nextInt(12)));
  }
}
