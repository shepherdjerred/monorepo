package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.Flood;
import com.shepherdjerred.thestorm.sndbots.domain.live.Goal;
import com.shepherdjerred.thestorm.sndbots.domain.live.Reach;
import com.shepherdjerred.thestorm.sndbots.domain.live.SearchRequest;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Small places that whoever is in them cannot walk out of unhurt: a shut room, the top of a tower.
 * It does not follow that there is no way in, as one can drop into a hole.
 */
final class Pockets {
  /** The most cells a small place has. */
  static final int SMALL = 600;

  /** How long somewhere that turned out not to be small is not looked at again. */
  private static final long OPEN_TICKS = 100;

  private static final int KEPT = 16;

  /** Nowhere is the goal, so that a flood goes everywhere. */
  private static final Goal.Place NOWHERE = (x, y, z) -> false;

  private final Deque<Reach> pockets = new ArrayDeque<>();
  private final Map<BlockPos, Long> open =
      new LinkedHashMap<>() {
        private static final long serialVersionUID = 1;

        @Override
        protected boolean removeEldestEntry(Map.Entry<BlockPos, Long> eldest) {
          return size() > KEPT;
        }
      };
  private long looked;

  synchronized long looked() {
    return looked;
  }

  /** Whether a body at {@code feet} is in one at {@code tick}. */
  synchronized boolean hold(Vec3 feet, BlockView blocks, long tick) {
    pockets.removeIf(pocket -> !pocket.holds(blocks));
    if (pockets.stream().anyMatch(pocket -> pocket.speaksFor(feet, 0))) return true;
    var cell = BlockPos.of(feet);
    if (open.getOrDefault(cell, tick) > tick) return false;
    var flood = new Flood(blocks);
    flood.start(blocks, SearchRequest.of(feet, Goal.in(cell, cell, NOWHERE)));
    var whole = flood.goOn(SMALL);
    looked += flood.looked();
    if (whole && flood.reach().count() > 0) {
      pockets.addFirst(flood.reach());
      if (pockets.size() > KEPT) pockets.removeLast();
      return true;
    }
    open.remove(cell);
    open.put(cell, tick + OPEN_TICKS);
    return false;
  }
}
