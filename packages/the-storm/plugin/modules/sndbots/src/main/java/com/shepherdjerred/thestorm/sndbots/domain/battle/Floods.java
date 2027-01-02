package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.live.Flood;
import com.shepherdjerred.thestorm.sndbots.domain.live.Goal;
import com.shepherdjerred.thestorm.sndbots.domain.live.Pilot;
import com.shepherdjerred.thestorm.sndbots.domain.live.Reach;
import com.shepherdjerred.thestorm.sndbots.domain.live.SearchRequest;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.Optional;

/**
 * Everywhere that bots were lately found to be cut off in. Finding out may mean looking at all of a
 * battlefield, so one bot at a time does it, over as many thoughts as it takes. Any thread may ask.
 */
final class Floods {
  /** How many cells a tick, over time, may be looked at. */
  static final int CELLS_A_TICK = 2000;

  /**
   * How many may be looked at in one tick, if none were in those before: a bot is not asked every
   * tick.
   */
  static final int CELLS_AT_ONCE = 5 * CELLS_A_TICK;

  /** A bot that has not gone on with its look for so long is not going to. */
  static final long GIVEN_UP_TICKS = 30;

  /** How many answers are kept. Most of those cut off are so in the same few places. */
  private static final int ANSWERS = 8;

  /**
   * How many cells changed ground may add to an answer before it is better to start afresh: a few
   * craters do not come to it.
   */
  private static final int ADDED_CELLS = 2000;

  private final Deque<Reach> answers = new ArrayDeque<>();
  private Optional<Look> look = Optional.empty();
  private long latest = -1;
  private long room;
  private long begun;
  private long looked;

  /** What {@code by} is finding out, and when it last went on with it. */
  private record Look(CombatantId by, Flood flood, SearchRequest asked, long tick) {

    /** Whether going on with it would answer {@code request} as well. */
    boolean answers(SearchRequest request) {
      var from = request.journey().from();
      return harm(request) <= harm(asked)
          && (flood.reach().speaksFor(from, harm(request))
              || BlockPos.of(from).equals(BlockPos.of(asked.journey().from())));
    }
  }

  /** Some of a look: so many cells. */
  private record Turn(Look look, int cells) {}

  synchronized long begun() {
    return begun;
  }

  synchronized long looked() {
    return looked;
  }

  /**
   * Everywhere that can be walked to, or up to the goal. Empty if that is not known yet: because
   * another bot is looking, or this one has not seen all of it.
   */
  Optional<Reach> ask(Pilot.Scene scene, SearchRequest request) {
    var known = known(scene, request);
    if (known.isPresent()) return known;
    return turn(scene, request)
        .filter(this::goOn)
        .map(turn -> turn.look().flood().reach())
        .flatMap(reach -> answer(reach, scene, request));
  }

  /** What was found, if it still answers {@code request}: that may have changed on the way. */
  private Optional<Reach> answer(Reach reach, Pilot.Scene scene, SearchRequest request) {
    var leads = reach.leadsTo(request.journey().goal());
    if (reach.met()) return Optional.of(reach).filter(met -> leads);
    return known(scene, request)
        .or(() -> Optional.of(reach).filter(all -> !leads && all.holds(scene.blocks())));
  }

  private static int harm(SearchRequest request) {
    return request.abilities().injury().most();
  }

  /** What is left to look at this tick, all of it taken, if it is for {@code scene}'s bot. */
  private synchronized Optional<Turn> turn(Pilot.Scene scene, SearchRequest request) {
    refill(scene.tick());
    var bot = scene.self().id();
    var others = look.filter(now -> !now.by().equals(bot));
    if (others.filter(now -> scene.tick() - now.tick() <= GIVEN_UP_TICKS).isPresent())
      return Optional.empty();
    if (room <= 0) return Optional.empty();
    var mine =
        look.filter(now -> now.by().equals(bot) && now.answers(request))
            .map(now -> new Look(bot, now.flood(), now.asked(), scene.tick()))
            .orElseGet(() -> begin(scene, request));
    look = Optional.of(mine);
    var cells = (int) room;
    room = 0;
    return Optional.of(new Turn(mine, cells));
  }

  private void refill(long tick) {
    if (tick <= latest) return;
    room = Math.min(CELLS_AT_ONCE, room + CELLS_A_TICK * (tick - latest));
    latest = tick;
  }

  private Look begin(Pilot.Scene scene, SearchRequest request) {
    begun++;
    var flood = new Flood(scene.blocks());
    flood.start(scene.blocks(), request);
    charge(flood.looked(), 0);
    return new Look(scene.self().id(), flood, request, scene.tick());
  }

  /** Leaps are looked for from cells that have been paid for, unless there are more of those. */
  private void charge(int cells, int leaps) {
    room -= Math.max(cells, leaps);
    looked += cells;
  }

  /** Looks at as many cells as it is its turn for; whether that was all there are. */
  private boolean goOn(Turn turn) {
    var flood = turn.look().flood();
    var before = flood.looked();
    var leapt = flood.leapt();
    var whole = flood.goOn(turn.cells());
    settle(turn, flood.looked() - before, flood.leapt() - leapt, whole);
    return whole;
  }

  private synchronized void settle(Turn turn, int cells, int leaps, boolean whole) {
    room += turn.cells();
    charge(cells, leaps);
    if (!whole) return;
    look = look.filter(now -> now.flood() != turn.look().flood());
    var reach = turn.look().flood().reach();
    if (!reach.met() && reach.count() > 0) answers.addFirst(reach);
    if (answers.size() > ANSWERS) answers.removeLast();
  }

  /**
   * Everywhere that can be walked to, if that is known and is not the goal: what was found for
   * another that could get to everywhere this one can.
   */
  synchronized Optional<Reach> known(Pilot.Scene scene, SearchRequest request) {
    refill(scene.tick());
    var journey = request.journey();
    for (var reach : List.copyOf(answers)) {
      if (!reach.spans(journey.from())) continue;
      var now = upToDate(reach, scene.blocks(), journey.goal());
      if (now.filter(answer -> answer.speaksFor(journey.from(), harm(request)))
          .filter(answer -> !answer.leadsTo(journey.goal()))
          .isPresent()) return now;
    }
    return Optional.empty();
  }

  /**
   * {@code reach} for the blocks as they are, in its place. Empty if it is no more use, or if there
   * is nothing left of this tick to find out with: then it is kept until there is. The last to be
   * brought up to date in a tick may take more than is left, which the next ticks have less for.
   */
  private Optional<Reach> upToDate(Reach reach, BlockView blocks, Goal goal) {
    if (reach.holds(blocks)) return Optional.of(reach);
    if (room <= 0) return Optional.empty();
    answers.remove(reach);
    var flood = new Flood(blocks);
    var now = flood.again(reach, blocks, goal, ADDED_CELLS);
    charge(flood.looked(), flood.leapt());
    now.ifPresent(answers::addFirst);
    return now;
  }
}
