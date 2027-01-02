package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.Claim;
import com.shepherdjerred.thestorm.sndbots.domain.live.Flood;
import com.shepherdjerred.thestorm.sndbots.domain.live.Goal;
import com.shepherdjerred.thestorm.sndbots.domain.live.LivePath;
import com.shepherdjerred.thestorm.sndbots.domain.live.LocalSearch;
import com.shepherdjerred.thestorm.sndbots.domain.live.Pilot;
import com.shepherdjerred.thestorm.sndbots.domain.live.Reach;
import com.shepherdjerred.thestorm.sndbots.domain.live.Recheck;
import com.shepherdjerred.thestorm.sndbots.domain.live.SearchRequest;
import com.shepherdjerred.thestorm.sndbots.domain.live.ShortRange;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.Optional;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.LongAdder;
import java.util.function.Function;
import java.util.function.Predicate;

/**
 * Searches, each used by one thread at a time, how many large ones are left this tick, and where
 * bots were lately found to be cut off.
 */
final class Charts implements Pilot.Chartroom {
  static final int LARGE_SEARCHES = 3;

  /** How many cells a tick, over time, may be looked at to find out where bots can get to. */
  static final int FLOODED_CELLS = 2000;

  /** How many answers are kept. Most of those cut off are so in the same few places. */
  private static final int ANSWERS = 8;

  /**
   * How many cells changed ground may add to an answer before it is better to start afresh: a few
   * craters do not come to it.
   */
  private static final int ADDED_CELLS = 2000;

  private final Queue<LocalSearch> idle = new ConcurrentLinkedQueue<>();
  private final LongAdder searches = new LongAdder();
  private final LongAdder positions = new LongAdder();
  private final Optional<Guides> guides;
  private long rationed = -1;
  private int left;
  private final Crossings crossings;
  private final Deque<Reach> floods = new ArrayDeque<>();
  private long flooded = -1;
  private long room;

  /**
   * @param map the ground as it was, if there is a map of it
   * @param alive whether a bot is alive
   */
  Charts(Optional<NavGraph> map, Predicate<CombatantId> alive) {
    guides = map.map(Guides::new);
    crossings = new Crossings(alive);
  }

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

  /** Working one out looks at the whole map, so it counts as a large search. */
  @Override
  public Optional<Goal.Guide> guide(Vec3 end, long tick) {
    return guides.flatMap(known -> known.to(end, () -> large(tick)));
  }

  @Override
  public LivePath find(BlockView blocks, SearchRequest request) {
    var path = with(blocks, search -> search.find(blocks, request));
    searches.increment();
    positions.add(path.effort().expanded());
    return path;
  }

  /**
   * One flood may take many ticks' worth, and then nobody gets another until that is made up for.
   */
  @Override
  public Optional<Reach> reach(BlockView blocks, SearchRequest request, long tick) {
    var known = known(blocks, request);
    if (known.isPresent()) return known;
    return room(tick) ? Optional.of(flood(blocks, request)) : Optional.empty();
  }

  @Override
  public Reach reach(BlockView blocks, SearchRequest request) {
    return known(blocks, request).orElseGet(() -> flood(blocks, request));
  }

  private synchronized boolean room(long tick) {
    if (tick > flooded) {
      room = Math.min(FLOODED_CELLS, room + FLOODED_CELLS * (tick - flooded));
      flooded = tick;
    }
    return room > 0;
  }

  /** What was found for another that could get to everywhere this one can, if not to the goal. */
  private synchronized Optional<Reach> known(BlockView blocks, SearchRequest request) {
    var journey = request.journey();
    var harm = request.abilities().injury().most();
    for (var reach : List.copyOf(floods)) {
      if (!reach.spans(journey.from())) continue;
      var now = upToDate(reach, blocks, journey.goal());
      if (now.filter(answer -> answer.speaksFor(journey.from(), harm))
          .filter(answer -> !answer.leadsTo(journey.goal()))
          .isPresent()) return now;
    }
    return Optional.empty();
  }

  /** {@code reach} for the blocks as they are, in its place; empty if it is no more use. */
  private Optional<Reach> upToDate(Reach reach, BlockView blocks, Goal goal) {
    if (reach.holds(blocks)) return Optional.of(reach);
    floods.remove(reach);
    var now = new Flood(blocks).again(reach, blocks, goal, ADDED_CELLS);
    now.ifPresent(answer -> {
      positions.add(answer.count() - reach.count());
      floods.addFirst(answer);
    });
    return now;
  }

  @Override
  public Optional<Reach> cutOff(BlockView blocks, SearchRequest request) {
    return known(blocks, request);
  }

  @Override
  public boolean taken(Claim claim, long tick) {
    return crossings.taken(claim, tick);
  }

  @Override
  public boolean claim(Claim claim, long tick, long until) {
    return crossings.claim(claim, tick, until);
  }

  /** {@code bot} has nothing to dig or build. */
  void leave(CombatantId bot) {
    crossings.leave(bot);
  }

  private Reach flood(BlockView blocks, SearchRequest request) {
    var reach = new Flood(blocks).from(blocks, request);
    searches.increment();
    positions.add(reach.count());
    synchronized (this) {
      room -= reach.count();
      if (!reach.met()) floods.addFirst(reach);
      if (floods.size() > ANSWERS) floods.removeLast();
    }
    return reach;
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
