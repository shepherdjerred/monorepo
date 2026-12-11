package com.shepherdjerred.thestorm.spells.domain.geometry;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.function.Function;
import java.util.stream.IntStream;

/** Finds a vanilla-size rectangular obsidian frame surrounding an empty starting block. */
public record PortalOpening(Axis axis, List<BlockPos> interior) {

  private static final int MAX = 21;

  public PortalOpening {
    interior = List.copyOf(interior);
  }

  public enum Cell {
    FRAME,
    EMPTY,
    OTHER
  }

  public enum Axis {
    X,
    Z;

    BlockPos across(BlockPos start, int amount) {
      return this == X ? start.offset(amount, 0, 0) : start.offset(0, 0, amount);
    }
  }

  public static Optional<PortalOpening> find(BlockPos seed, Function<BlockPos, Cell> cellAt) {
    if (cellAt.apply(seed) != Cell.EMPTY) {
      return Optional.empty();
    }
    for (var axis : Axis.values()) {
      var opening = scan(axis, seed, cellAt);
      if (opening.isPresent()) {
        return opening;
      }
    }
    return Optional.empty();
  }

  private static Optional<PortalOpening> scan(
      Axis axis, BlockPos seed, Function<BlockPos, Cell> cellAt) {
    var foot = seed;
    for (var drop = 0; drop < MAX && cellAt.apply(foot.below()) == Cell.EMPTY; drop++) {
      foot = foot.below();
    }
    var left = foot;
    for (var step = 0; step < MAX && cellAt.apply(axis.across(left, -1)) == Cell.EMPTY; step++) {
      left = axis.across(left, -1);
    }
    var width = width(axis, left, cellAt);
    if (width < 2) {
      return Optional.empty();
    }
    var air = new ArrayList<BlockPos>();
    for (var y = 0; y <= MAX; y++) {
      var row = left.offset(0, y, 0);
      if (y >= 3 && framed(axis, row, width, cellAt)) {
        return Optional.of(new PortalOpening(axis, air));
      }
      var open = openRow(axis, row, width, cellAt);
      if (y == MAX || open.isEmpty()) {
        return Optional.empty();
      }
      air.addAll(open);
    }
    return Optional.empty();
  }

  private static int width(Axis axis, BlockPos left, Function<BlockPos, Cell> cellAt) {
    var width = 0;
    while (width < MAX
        && cellAt.apply(axis.across(left, width)) == Cell.EMPTY
        && cellAt.apply(axis.across(left, width).below()) == Cell.FRAME) {
      width++;
    }
    return width;
  }

  private static boolean framed(
      Axis axis, BlockPos row, int width, Function<BlockPos, Cell> cellAt) {
    for (var x = 0; x < width; x++) {
      if (cellAt.apply(axis.across(row, x)) != Cell.FRAME) {
        return false;
      }
    }
    return true;
  }

  private static List<BlockPos> openRow(
      Axis axis, BlockPos row, int width, Function<BlockPos, Cell> cellAt) {
    if (cellAt.apply(axis.across(row, -1)) != Cell.FRAME
        || cellAt.apply(axis.across(row, width)) != Cell.FRAME) {
      return List.of();
    }
    var opening = IntStream.range(0, width).mapToObj(x -> axis.across(row, x)).toList();
    return opening.stream().allMatch(block -> cellAt.apply(block) == Cell.EMPTY)
        ? opening
        : List.of();
  }
}
