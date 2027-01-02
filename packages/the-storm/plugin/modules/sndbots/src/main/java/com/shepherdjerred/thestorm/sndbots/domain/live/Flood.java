package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellCode;
import com.shepherdjerred.thestorm.sndbots.domain.map.Footing;
import com.shepherdjerred.thestorm.sndbots.domain.map.MoveRules;
import com.shepherdjerred.thestorm.sndbots.domain.map.Moves;
import com.shepherdjerred.thestorm.sndbots.domain.map.Reckoning;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Deque;
import java.util.List;
import java.util.Optional;
import java.util.PriorityQueue;
import java.util.Queue;

/**
 * Finds everywhere a body can get to on foot, by the steps a search would take and with no limit to
 * how far. A search that stops short proves nothing: this is what says that there is no way. Not
 * for two threads at once.
 */
public final class Flood implements Reckoning {

  private final Footing footing = new Footing(this::code);
  private final MoveRules rules = new MoveRules(footing);
  private BlockView blocks;
  private Reach reach;
  private Goal goal = Goal.at(new BlockPos(0, 0, 0));
  private int spent;
  private int looked;
  private int leapt;

  // How many of each there may be before it stops.
  private int most;
  private int mostLeapt;

  /** A cell to go on from, and how far it is from the goal. */
  private record Open(BlockPos cell, double apart) {}

  // By what getting there cost. Those to walk on from go first, as nobody need leap to where they
  // can walk; then those walked from already, to leap from.
  private final List<Queue<Open>> walks = new ArrayList<>();
  private final List<Deque<BlockPos>> leaps = new ArrayList<>();

  public Flood(BlockView blocks) {
    this.blocks = blocks;
    reach = new Reach(blocks, 0);
  }

  private int code(int x, int y, int z) {
    return CellCode.of(blocks, x, y, z);
  }

  /**
   * From where the body of {@code request} is, with falls that cost no more of its health in all
   * than it puts up with. Stops if it comes to the goal.
   */
  public Reach from(BlockView world, SearchRequest request) {
    start(world, request);
    goOn(Integer.MAX_VALUE);
    return reach;
  }

  /** Makes ready for the same, to be done a part at a time by {@link #goOn}. */
  public void start(BlockView world, SearchRequest request) {
    begin(new Reach(world, request.abilities().injury().most()), world, request.journey().goal());
    new Starts(footing, (cell, hop, ticks) -> visit(cell, 0)).find(request.journey().from());
  }

  /**
   * Looks at some {@code cells} more, and for leaps from no more than as many; whether that was all
   * there is, or came to the goal.
   */
  public boolean goOn(int cells) {
    most = (int) Math.min(Integer.MAX_VALUE, (long) looked + cells);
    mostLeapt = (int) Math.min(Integer.MAX_VALUE, (long) leapt + cells);
    while (spent < walks.size()) {
      spend();
      if (over()) return reach.met();
      spent++;
    }
    return true;
  }

  /** What it has come to so far. */
  public Reach reach() {
    return reach;
  }

  /** How many cells it has looked at, over and over if need be. */
  public int looked() {
    return looked;
  }

  /** From how many it has looked for leaps, which comes after and finds few more. */
  public int leapt() {
    return leapt;
  }

  /**
   * What is left of {@code before}, which came to no goal, now that the blocks have changed: it
   * goes on only from the cells whose steps may have, so shelling does not make everybody look at
   * everything again. It may keep cells that can no longer be got to, if they can be stood in, but
   * leaves out none that can. Empty if it comes to {@code sought}, or if there are more than {@code
   * limit} cells to look at, new ones and those whose steps may have changed together.
   */
  public Optional<Reach> again(Reach before, BlockView world, Goal sought, int limit) {
    begin(before.over(world), world, sought);
    var unsettled = before.unsettled(world, limit);
    if (unsettled.isEmpty()) return Optional.empty();
    for (var cell : unsettled.orElseThrow()) {
      reach.loosen();
      looked++;
      if (!footing.node(cell.x(), cell.y(), cell.z())) {
        reach.drop(cell);
        continue;
      }
      spent = before.known(cell.x(), cell.y(), cell.z()) - 1;
      expand(cell, rules.at(cell.x(), cell.y(), cell.z()).useful(this));
    }
    spent = 0;
    return goOn(limit - looked) && !reach.met() ? Optional.of(reach) : Optional.empty();
  }

  private void begin(Reach fresh, BlockView world, Goal sought) {
    blocks = world;
    goal = sought;
    reach = fresh;
    spent = 0;
    looked = 0;
    leapt = 0;
    walks.clear();
    leaps.clear();
    for (var level = 0; level <= fresh.most(); level++) {
      walks.add(new PriorityQueue<>(Comparator.comparingDouble(Open::apart)));
      leaps.add(new ArrayDeque<>());
    }
  }

  private boolean over() {
    return reach.met() || looked >= most || leapt >= mostLeapt;
  }

  /** Goes everywhere that costs as much as is now spent. */
  private void spend() {
    var walking = walks.get(spent);
    var leaping = leaps.get(spent);
    while (!over() && !(walking.isEmpty() && leaping.isEmpty())) {
      var open = walking.poll();
      if (open == null) {
        var cell = leaping.remove();
        leapt++;
        expand(cell, rules.at(cell.x(), cell.y(), cell.z()).useful(this));
      } else if (cheapest(open.cell())) {
        var cell = open.cell();
        leaping.add(cell);
        expand(cell, rules.at(cell.x(), cell.y(), cell.z()).withoutLeaps());
      }
    }
  }

  private boolean cheapest(BlockPos cell) {
    return reach.known(cell.x(), cell.y(), cell.z()) == spent + 1;
  }

  private void visit(BlockPos cell, int harm) {
    if (!reach.add(cell, harm)) return;
    looked++;
    if (goal.reached(cell.x(), cell.y(), cell.z())) reach.meets();
    walks.get(harm).add(new Open(cell, goal.apart(cell.x(), cell.y(), cell.z())));
  }

  private void expand(BlockPos cell, Moves moves) {
    for (var move = 0; move < moves.count(); move++) {
      var harm = spent + moves.damage(move);
      if (harm >= walks.size()
          || beaten(moves.x(move), moves.y(move), moves.z(move), 0)
          || Ladders.unheld(footing, cell, moves, move)) continue;
      visit(new BlockPos(moves.x(move), moves.y(move), moves.z(move)), harm);
    }
  }

  /** Time is nothing here, so wherever can be walked to needs no leap. */
  @Override
  public float onFoot(int toX, int toY, int toZ, float ticks) {
    return 0;
  }

  @Override
  public float leapPreparation() {
    return 0;
  }

  @Override
  public boolean beaten(int toX, int toY, int toZ, float ticks) {
    var known = reach.known(toX, toY, toZ);
    return known != 0 && known <= spent + 1;
  }
}
