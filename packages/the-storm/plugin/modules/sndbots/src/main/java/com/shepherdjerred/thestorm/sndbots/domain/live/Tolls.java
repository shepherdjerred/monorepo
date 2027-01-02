package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.List;

/**
 * What one automaton pays for a way beyond the time it takes, so that a squad does not all take the
 * same one and none keeps changing its mind.
 *
 * @param ground what a cell costs over and above, in ticks: for crowding, danger or a lit fuse
 * @param whim how this automaton sees the ground differently from the next
 * @param trail the way it is already going
 */
public record Tolls(Ground ground, Whim whim, Trail trail) {
  public static final Tolls NONE =
      new Tolls((x, y, z) -> 0, new Whim(0, 0), new Trail(List.of(), 0));

  /** Extra ticks to enter a cell, never negative. */
  @FunctionalInterface
  public interface Ground {
    float ticks(int x, int y, int z);
  }

  /** What a step costs for the ground between its ends: a leap over a bad place is no way by it. */
  float over(BlockPos from, int toX, int toZ) {
    var far = toX - from.x();
    var wide = toZ - from.z();
    var span = Math.max(Math.abs(far), Math.abs(wide));
    var toll = 0f;
    for (var cell = 1; cell < span; cell++)
      toll +=
          ground.ticks(
              from.x() + Math.round((float) far * cell / span),
              from.y(),
              from.z() + Math.round((float) wide * cell / span));
    return toll;
  }

  /**
   * One automaton's own view of the ground.
   *
   * @param seed the automaton's own
   * @param share the most a patch of ground is marked up by, as a share of the time to cross it
   */
  public record Whim(long seed, float share) {
    public Whim {
      if (!(share >= 0)) throw new IllegalArgumentException("negative whim");
    }

    /** The mark-up on a cell: the same over patches four blocks wide, so that it turns routes. */
    float at(int x, int y, int z) {
      if (share == 0) return 0;
      var patch = ((long) (x >> 2) * 73_856_093) ^ ((long) (y >> 2) * 19_349_663);
      var mixed = (seed ^ patch ^ ((long) (z >> 2) * 83_492_791)) * 0x9E37_79B9_7F4A_7C15L;
      mixed = (mixed ^ (mixed >>> 32)) * 0xD6E8_FEB8_6659_FD93L;
      return share * ((mixed >>> 40) / (float) (1 << 24));
    }
  }

  /**
   * A liking for the way already begun.
   *
   * @param cells where its present path goes
   * @param share how much longer a way off that path seems than it is, as a share of its time
   */
  public record Trail(List<BlockPos> cells, float share) {
    public Trail {
      cells = List.copyOf(cells);
      if (!(share >= 0)) throw new IllegalArgumentException("negative preference");
    }

    public static Trail of(List<Step> steps, float share) {
      return new Trail(steps.stream().map(Step::cell).toList(), share);
    }
  }
}
