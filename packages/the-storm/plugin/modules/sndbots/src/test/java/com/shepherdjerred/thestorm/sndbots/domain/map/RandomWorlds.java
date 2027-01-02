package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.List;
import java.util.Optional;
import java.util.random.RandomGenerator;
import java.util.stream.Stream;

/**
 * Small random worlds that between them hold every block shape and every kind of step: cluttered
 * space, rolling ground with holes, floating platforms, flooded hollows and shafts of ladders.
 */
public final class RandomWorlds {

  /** What a world is mostly made of. */
  public enum Style {
    CLUTTER,
    HILLS,
    PLATFORMS,
    FLOODED,
    SHAFTS
  }

  private static final List<BlockPos> ORIGINS =
      List.of(
          new BlockPos(0, 0, 0), new BlockPos(-1507, -60, 2311), new BlockPos(29_999_900, 200, -8));

  private final RandomGenerator random;
  private final GridBounds bounds;
  private final TestBlocks blocks;

  private RandomWorlds(RandomGenerator random) {
    this.random = random;
    var origin = ORIGINS.get(random.nextInt(ORIGINS.size()));
    bounds =
        new GridBounds(origin, 7 + random.nextInt(8), 7 + random.nextInt(8), 7 + random.nextInt(8));
    blocks = new TestBlocks(bounds);
  }

  /** One world, the same for the same draws. */
  public static TestBlocks world(Style style, RandomGenerator random) {
    var world = new RandomWorlds(random);
    switch (style) {
      case CLUTTER -> world.clutter();
      case HILLS -> world.hills(false);
      case PLATFORMS -> world.platforms();
      case FLOODED -> world.hills(true);
      case SHAFTS -> world.shafts();
    }
    world.sprinkle();
    return world.blocks;
  }

  /** The map baked from {@code blocks}, for tests outside this package to hold things against. */
  public static NavGraph graph(BlockClassification blocks) {
    return NavGraphBuilder.build(blocks);
  }

  /** Two places in {@code blocks}, which are kept as portals where they are under water. */
  static NavSites sites(TestBlocks blocks, RandomGenerator random) {
    var bounds = blocks.bounds();
    return new NavSites(
        List.of(
            new NavSites.Site("a", Optional.of("red"), cell(bounds, random)),
            new NavSites.Site("b", Optional.of("blue"), cell(bounds, random))),
        List.of());
  }

  private static BlockPos cell(GridBounds bounds, RandomGenerator random) {
    return bounds
        .origin()
        .offset(
            random.nextInt(bounds.sizeX()),
            random.nextInt(bounds.sizeY()),
            random.nextInt(bounds.sizeZ()));
  }

  private Stream<BlockPos> columns() {
    return Stream.iterate(0, x -> x < bounds.sizeX(), x -> x + 1)
        .flatMap(x ->
            Stream.iterate(0, z -> z < bounds.sizeZ(), z -> z + 1)
                .map(z -> bounds.origin().offset(x, 0, z)));
  }

  private void column(BlockPos foot, int height, BlockShape shape) {
    for (var y = 0; y < Math.min(height, bounds.sizeY()); y++)
      blocks.set(foot.offset(0, y, 0), shape);
  }

  private void clutter() {
    var density = 0.1 + random.nextDouble() * 0.35;
    columns()
        .forEach(foot -> {
          column(foot, 1, BlockShape.FULL);
          for (var y = 1; y < bounds.sizeY(); y++)
            if (random.nextDouble() < density) place(foot.offset(0, y, 0));
        });
  }

  private void hills(boolean flooded) {
    var level = 1 + random.nextInt(4);
    var slope = random.nextDouble() * 0.8;
    columns()
        .forEach(foot -> {
          var bump = random.nextDouble() < slope ? random.nextInt(3) : 0;
          var hole = random.nextInt(8) == 0;
          var height = hole ? random.nextInt(2) : level + bump;
          if (flooded) column(foot, level + 2 + random.nextInt(2), BlockShape.LIQUID);
          column(foot, flooded ? random.nextInt(level + 4) : height, BlockShape.FULL);
        });
  }

  private void platforms() {
    for (var i = 0; i < 9; i++) {
      var corner = cell(bounds, random);
      var size = 1 + random.nextInt(4);
      var shape = random.nextInt(4) == 0 ? BlockShape.SLAB_BOTTOM : BlockShape.FULL;
      for (var x = 0; x < size; x++)
        for (var z = 0; z < size; z++) {
          var cell = corner.offset(x, 0, z);
          if (bounds.contains(cell)) blocks.set(cell, shape);
        }
    }
  }

  private void shafts() {
    columns()
        .forEach(foot -> {
          if (random.nextInt(3) > 0) column(foot, random.nextInt(bounds.sizeY()), BlockShape.FULL);
          else if (random.nextBoolean())
            column(foot, random.nextInt(bounds.sizeY()), BlockShape.LADDER);
          else column(foot, 1, BlockShape.FULL);
        });
  }

  private void sprinkle() {
    var count = random.nextInt(bounds.volume() / 12);
    for (var i = 0; i < count; i++) place(cell(bounds, random));
  }

  private void place(BlockPos cell) {
    var shapes = BlockShape.values();
    switch (random.nextInt(8)) {
      case 0 -> blocks.cobweb(cell);
      case 1, 2 -> {
        var facings = StairQuarters.Facing.values();
        blocks.stair(cell, facings[random.nextInt(facings.length)]);
      }
      case 3 -> blocks.set(cell, BlockShape.SLAB_BOTTOM);
      default -> blocks.set(cell, shapes[random.nextInt(shapes.length)]);
    }
  }
}
