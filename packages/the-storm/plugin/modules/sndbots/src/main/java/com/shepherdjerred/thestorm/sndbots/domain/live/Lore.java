package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.Cube;
import java.util.HashSet;
import java.util.Optional;

/**
 * What one automaton's searches have taught it of the ground between it and where it is going. A
 * search that stops short says how far the goal really is from each cell it looked at; the next
 * begins from that, so it looks elsewhere and the automaton never paces between two ends of a wall.
 * Each time round the same ground would seem further still, and the truth is a limit to that, so it
 * gets there in the end if there is a way (Korf's learning real-time A*).
 */
public final class Lore implements Goal.Guide {
  /** What was learned is dropped once nothing has been for so long: the blocks change. */
  private static final long REMEMBERED_TICKS = 600;

  /** A goal that moves about by no more than this is taken to be where it was. */
  private static final double SAME_GOAL = 10;

  private static final int MOST_CELLS = 1 << 16;
  private static final int FEWEST = 1 << 11;

  // Open addressing; a cell of zero is a free slot.
  private long[] cells = new long[0];
  private float[] ticks = new float[0];
  private int count;
  private long learned;
  private Optional<BlockPos> goal = Optional.empty();
  private long revision;

  // How much nearer the goal may have come to everywhere since the first lesson, by moving.
  private float drift;

  /** Before each search: forgets what it knew of any part of the ground that has changed. */
  void look(BlockView blocks) {
    if (count > 0) {
      var changed = new HashSet<>(blocks.changedSince(revision));
      if (!changed.isEmpty())
        for (var slot = 0; slot < cells.length; slot++)
          if (cells[slot] != 0 && changed.contains(Cube.of(Lessons.cellOf(cells[slot]))))
            ticks[slot] = Float.NEGATIVE_INFINITY;
    }
    revision = blocks.revision();
  }

  /** Before each search: where it will make for. */
  public void toward(BlockPos next, Pace pace, long tick) {
    if (count > 0 && (tick - learned > REMEMBERED_TICKS || count > MOST_CELLS)) forget();
    if (goal.filter(was -> was.feet().distance(next.feet()) <= SAME_GOAL).isPresent()) return;
    goal.ifPresent(was -> drift += (float) nearer(was, next, pace));
    goal = Optional.of(next);
  }

  private static double nearer(BlockPos was, BlockPos next, Pace pace) {
    return pace.fewest(next.x() - was.x(), next.y() - was.y(), next.z() - was.z());
  }

  /** After each search: what it found out. */
  public void learn(Lessons lessons, long tick) {
    if (lessons.count() == 0) return;
    learned = tick;
    for (var index = 0; index < lessons.count(); index++) {
      if (count * 2 >= cells.length) grow();
      put(lessons.cell(index), lessons.ticks(index) + drift);
    }
  }

  /** Starts afresh. */
  void forget() {
    cells = new long[0];
    ticks = new float[0];
    count = 0;
    drift = 0;
  }

  @Override
  public double ticks(int x, int y, int z) {
    if (count == 0) return 0;
    var key = Lessons.key(x, y, z);
    var slot = slot(key);
    return cells[slot] == key ? ticks[slot] - drift : 0;
  }

  private void put(long key, float toGo) {
    var slot = slot(key);
    if (cells[slot] != key) count++;
    cells[slot] = key;
    ticks[slot] = toGo;
  }

  /** Where a cell is, or would go. */
  private int slot(long key) {
    var mask = cells.length - 1;
    var slot = (int) ((key * 0x9E37_79B9_7F4A_7C15L) >>> 40) & mask;
    while (cells[slot] != 0 && cells[slot] != key) slot = (slot + 1) & mask;
    return slot;
  }

  private void grow() {
    var oldCells = cells;
    var oldTicks = ticks;
    cells = new long[Math.max(FEWEST, oldCells.length * 2)];
    ticks = new float[cells.length];
    count = 0;
    for (var index = 0; index < oldCells.length; index++)
      if (oldCells[index] != 0) put(oldCells[index], oldTicks[index]);
  }
}
