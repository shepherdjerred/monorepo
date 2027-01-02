package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.live.LivePath;
import com.shepherdjerred.thestorm.sndbots.domain.live.LocalSearch;
import com.shepherdjerred.thestorm.sndbots.domain.live.Pilot;
import com.shepherdjerred.thestorm.sndbots.domain.live.Recheck;
import com.shepherdjerred.thestorm.sndbots.domain.live.SearchRequest;
import com.shepherdjerred.thestorm.sndbots.domain.live.ShortRange;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import java.util.Optional;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.LongAdder;
import java.util.function.Function;

/** Searches, each used by one thread at a time, and how many large ones are left this tick. */
final class Charts implements Pilot.Chartroom {
  static final int LARGE_SEARCHES = 3;

  private final Queue<LocalSearch> idle = new ConcurrentLinkedQueue<>();
  private final LongAdder searches = new LongAdder();
  private final LongAdder positions = new LongAdder();
  private long rationed = -1;
  private int left;

  long searches() {
    return searches.sum();
  }

  long positions() {
    return positions.sum();
  }

  /**
   * Workers may still be thinking about one tick when others begin on the next. The late ones draw
   * on what is left for the newer tick: going back would give every switch a fresh allowance.
   */
  @Override
  public synchronized boolean large(long tick) {
    if (tick > rationed) {
      rationed = tick;
      left = LARGE_SEARCHES;
    }
    if (left == 0) return false;
    left--;
    return true;
  }

  @Override
  public LivePath find(BlockView blocks, SearchRequest request) {
    var path = with(blocks, search -> search.find(blocks, request));
    searches.increment();
    positions.add(path.effort().expanded());
    return path;
  }

  @Override
  public Recheck recheck(BlockView blocks, ShortRange.Ahead ahead) {
    return with(blocks, search -> search.recheck(blocks, ahead));
  }

  private <T> T with(BlockView blocks, Function<LocalSearch, T> use) {
    var search = Optional.ofNullable(idle.poll()).orElseGet(() -> new LocalSearch(blocks));
    try {
      return use.apply(search);
    } finally {
      idle.add(search);
    }
  }
}
