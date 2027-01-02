package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.Claim;
import com.shepherdjerred.thestorm.sndbots.domain.live.Goal;
import com.shepherdjerred.thestorm.sndbots.domain.live.LivePath;
import com.shepherdjerred.thestorm.sndbots.domain.live.LocalSearch;
import com.shepherdjerred.thestorm.sndbots.domain.live.Pilot;
import com.shepherdjerred.thestorm.sndbots.domain.live.Reach;
import com.shepherdjerred.thestorm.sndbots.domain.live.Recheck;
import com.shepherdjerred.thestorm.sndbots.domain.live.SearchRequest;
import com.shepherdjerred.thestorm.sndbots.domain.live.ShortRange;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellCode;
import com.shepherdjerred.thestorm.sndbots.domain.map.Footing;
import com.shepherdjerred.thestorm.sndbots.domain.map.Islands;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.Optional;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.LongAdder;
import java.util.function.Function;
import java.util.function.Predicate;

/**
 * Searches, each used by one thread at a time, how many large ones are left this tick, where bots
 * were lately found to be cut off and who is digging a way out.
 */
final class Charts implements Pilot.Chartroom {
  static final int LARGE_SEARCHES = 3;

  /** How far off open ground is looked for. */
  private static final int OPEN = 32;

  private final Queue<LocalSearch> idle = new ConcurrentLinkedQueue<>();
  private final LongAdder searches = new LongAdder();
  private final LongAdder positions = new LongAdder();
  private final Optional<Guides> guides;
  private long rationed = -1;
  private int left;
  private final Crossings crossings;
  private final Floods floods = new Floods();
  private final Optional<Islands> islands;
  private final Pockets pockets = new Pockets();

  /** Of the blocks that the map shows. */
  private final long mapped;

  /**
   * @param map the ground as it was, if there is a map of it
   * @param alive whether a bot is alive
   */
  Charts(Optional<Surveyed.Chart> map, Predicate<CombatantId> alive) {
    var graph = map.map(Surveyed.Chart::graph);
    guides = graph.map(Guides::new);
    islands = graph.map(Islands::new);
    mapped = map.map(Surveyed.Chart::revision).orElse(0L);
    crossings = new Crossings(alive);
  }

  long searches() {
    return searches.sum() + floods.begun();
  }

  long positions() {
    return positions.sum() + floods.looked() + pockets.looked();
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
  public Optional<Goal.Guide> guide(Vec3 from, Vec3 end, long tick) {
    return guides.flatMap(known -> known.to(from, end, () -> large(tick)));
  }

  @Override
  public LivePath find(BlockView blocks, SearchRequest request) {
    var path = with(blocks, search -> search.find(blocks, request));
    searches.increment();
    positions.add(path.effort().expanded());
    return path;
  }

  @Override
  public Optional<Reach> reach(Pilot.Scene scene, SearchRequest request) {
    return floods.ask(scene, request);
  }

  @Override
  public Optional<Reach> cutOff(Pilot.Scene scene, SearchRequest request) {
    return floods.known(scene, request);
  }

  /** Whether a body at {@code feet} is in a small place that it cannot walk out of unhurt. */
  boolean pocketed(Vec3 feet, BlockView blocks, long tick) {
    return pockets.hold(feet, blocks, tick);
  }

  /**
   * Whether there is no way from {@code from} to {@code end} by the map, and the ground there says
   * nothing else: nobody can walk out, and nothing has changed about it since the map was made. It
   * saves looking at all of a battlefield to be sure, which is only worth it to somebody who would
   * dig, or once there may be a way in.
   */
  boolean shut(Vec3 from, Vec3 end, BlockView blocks, long tick) {
    return islands.filter(map -> map.apart(from, end)).isPresent()
        && pocketed(end, blocks, tick)
        && !pockets.disturbed(end, blocks, mapped);
  }

  /** The nearest open ground to {@code place}: where one can go anywhere from, by the map. */
  Optional<Vec3> open(Vec3 place, BlockView blocks, long tick) {
    var footing = new Footing((x, y, z) -> CellCode.of(blocks, x, y, z));
    return islands
        .flatMap(map ->
            map.ashore(
                place,
                OPEN,
                cell ->
                    footing.node(cell.x(), cell.y(), cell.z())
                        && !pocketed(cell.feet(), blocks, tick)))
        .map(BlockPos::feet);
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
