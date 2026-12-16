package com.shepherdjerred.thestorm.essentials.domain.place;

import java.util.Optional;

/**
 * Where a player can stand without suffocating, burning or falling into the void: a {@link
 * Ground#FLOOR} block underfoot, two {@link Ground#OPEN} blocks for body and head, all inside the
 * world's height range.
 */
public final class SafeSpots {

  /** How many horizontal blocks away the search looks after trying the original column. */
  public static final int HORIZONTAL_SEARCH_DISTANCE = 8;

  private SafeSpots() {}

  /** What a block means for a player standing in or on it. */
  public enum Ground {
    /** Solid and harmless: something to stand on, and something a body cannot occupy. */
    FLOOR,
    /** Passable and harmless: air, plants, water, snow layers a body can occupy. */
    OPEN,
    /** Lava, fire, magma, cactus, portals and the like: neither floor nor space. */
    HAZARD
  }

  /** A world's blocks as {@link Ground}. */
  @FunctionalInterface
  public interface BlockView {
    /** The block at the coordinates, which are inside the height range. */
    Ground at(int x, int y, int z);
  }

  /**
   * A block coordinate.
   *
   * @param x block x
   * @param y block y (the feet)
   * @param z block z
   */
  public record BlockPos(int x, int y, int z) {

    /** The block containing {@code position}. */
    public static BlockPos of(Position position) {
      return new BlockPos(
          (int) Math.floor(position.x()),
          (int) Math.floor(position.y()),
          (int) Math.floor(position.z()));
    }

    BlockPos up(int blocks) {
      return new BlockPos(x, y + blocks, z);
    }
  }

  /**
   * A world's height range.
   *
   * @param min the lowest block y, inclusive
   * @param max the highest block y, exclusive
   */
  public record HeightRange(int min, int max) {
    public HeightRange {
      if (max <= min) {
        throw new IllegalArgumentException("max must be above min: " + min + ".." + max);
      }
    }

    boolean contains(int y) {
      return y >= min && y < max;
    }
  }

  /** Whether a player can stand with their feet at {@code feet}. */
  public static boolean isSafe(BlockView view, HeightRange range, BlockPos feet) {
    var below = feet.up(-1);
    var head = feet.up(1);
    if (!range.contains(below.y()) || !range.contains(head.y())) {
      return false;
    }
    return view.at(below.x(), below.y(), below.z()) == Ground.FLOOR
        && view.at(feet.x(), feet.y(), feet.z()) == Ground.OPEN
        && view.at(head.x(), head.y(), head.z()) == Ground.OPEN;
  }

  /**
   * The nearest safe spot in 3D Euclidean distance within {@link #HORIZONTAL_SEARCH_DISTANCE}
   * horizontal blocks and {@code range} vertically. Ties prefer staying closer to the original
   * column, then moving upward over downward, then smaller coordinates. Empty if no safe standing
   * space exists.
   */
  public static Optional<BlockPos> find(BlockView view, HeightRange range, BlockPos start) {
    if (isSafe(view, range, start)) {
      return Optional.of(start);
    }
    return new Search(view, range, start).run();
  }

  private static final class Search {
    private final BlockView view;
    private final HeightRange range;
    private final BlockPos start;
    private final int maxReach;
    private Optional<BlockPos> best = Optional.empty();
    private long bestDistSq = Long.MAX_VALUE;
    private long bestHorizSq = Long.MAX_VALUE;

    Search(BlockView view, HeightRange range, BlockPos start) {
      this.view = view;
      this.range = range;
      this.start = start;
      this.maxReach = verticalReach(range, start);
    }

    Optional<BlockPos> run() {
      consider(findInColumn(start.x(), start.z(), maxReach));
      for (var radius = 1; radius <= HORIZONTAL_SEARCH_DISTANCE; radius++) {
        if ((long) radius * radius >= bestDistSq) {
          break;
        }
        searchRing(radius);
      }
      return best;
    }

    private void searchRing(int radius) {
      for (var x = start.x() - radius; x <= start.x() + radius; x++) {
        for (var z = start.z() - radius; z <= start.z() + radius; z++) {
          if (Math.max(Math.abs(x - start.x()), Math.abs(z - start.z())) == radius) {
            checkColumn(x, z);
          }
        }
      }
    }

    private void checkColumn(int x, int z) {
      var horizSq = horizontalSquared(start, x, z);
      if (horizSq >= bestDistSq) {
        return;
      }
      var maxDy = maxAllowedDy(bestDistSq, horizSq, maxReach);
      consider(findInColumn(x, z, maxDy));
    }

    private void consider(Optional<BlockPos> candidate) {
      if (candidate.isEmpty()) {
        return;
      }
      var spot = candidate.orElseThrow();
      if (best.isEmpty() || isBetter(spot, best.orElseThrow())) {
        best = candidate;
        bestDistSq = distanceSquared(start, spot);
        bestHorizSq = horizontalSquared(start, spot.x(), spot.z());
      }
    }

    private boolean isBetter(BlockPos candidate, BlockPos current) {
      var distSq = distanceSquared(start, candidate);
      if (distSq != bestDistSq) return distSq < bestDistSq;
      var horizSq = horizontalSquared(start, candidate.x(), candidate.z());
      if (horizSq != bestHorizSq) return horizSq < bestHorizSq;
      var candidateUp = candidate.y() >= start.y();
      var currentUp = current.y() >= start.y();
      if (candidateUp != currentUp) return candidateUp;
      if (candidate.x() != current.x()) return candidate.x() < current.x();
      return candidate.z() < current.z();
    }

    private Optional<BlockPos> findInColumn(int x, int z, int maxDy) {
      var columnStart = new BlockPos(x, start.y(), z);
      for (var offset = 0; offset <= maxDy; offset++) {
        var above = columnStart.up(offset);
        if (isSafe(view, range, above)) return Optional.of(above);
        if (offset > 0) {
          var below = columnStart.up(-offset);
          if (isSafe(view, range, below)) return Optional.of(below);
        }
      }
      return Optional.empty();
    }
  }

  private static int verticalReach(HeightRange range, BlockPos start) {
    var reach =
        Math.max(
            Math.abs((long) start.y() - range.min()), Math.abs((long) range.max() - 1 - start.y()));
    return (int) Math.min(Integer.MAX_VALUE, reach);
  }

  private static int maxAllowedDy(long bestDistSq, long horizSq, int maxReach) {
    if (bestDistSq == Long.MAX_VALUE) {
      return maxReach;
    }
    var remaining = bestDistSq - horizSq;
    if (remaining <= 0) {
      return 0;
    }
    return (int) Math.min(maxReach, (long) Math.sqrt((double) remaining));
  }

  private static long horizontalSquared(BlockPos start, int x, int z) {
    var dx = (long) x - start.x();
    var dz = (long) z - start.z();
    return dx * dx + dz * dz;
  }

  private static long distanceSquared(BlockPos start, BlockPos candidate) {
    var dy = (long) candidate.y() - start.y();
    return horizontalSquared(start, candidate.x(), candidate.z()) + dy * dy;
  }
}
