package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.ArrayList;
import java.util.List;

/** Where an automaton lately got nowhere, whatever the blocks say, so that it tries another way. */
final class Mires {
  private static final long REMEMBERED_TICKS = 200;
  private static final float TOLL = 60;

  private record Mire(BlockPos cell, long until) {}

  private final List<Mire> mires = new ArrayList<>();

  void add(BlockPos cell, long tick) {
    mires.add(new Mire(cell, tick + REMEMBERED_TICKS));
  }

  /**
   * What they cost to enter at {@code tick} on the way to {@code goal}. That itself costs nothing:
   * there is no way round where it is going, and looking for one is a lot of work for a bot whose
   * place a friend is standing in.
   */
  Tolls.Ground tolls(Goal goal, long tick) {
    mires.removeIf(mire -> mire.until() <= tick);
    var now = mires.stream().map(Mire::cell).toList();
    return (x, y, z) -> {
      if (now.isEmpty() || goal.reached(x, y, z)) return 0;
      var toll = 0f;
      for (var cell : now) if (cell.x() == x && cell.y() == y && cell.z() == z) toll += TOLL;
      return toll;
    };
  }
}
