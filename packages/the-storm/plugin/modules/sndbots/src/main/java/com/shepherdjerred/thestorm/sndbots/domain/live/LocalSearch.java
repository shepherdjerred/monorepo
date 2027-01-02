package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockClassification;
import com.shepherdjerred.thestorm.sndbots.domain.map.Moves;
import com.shepherdjerred.thestorm.sndbots.domain.map.Reckoning;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import java.util.List;
import org.jspecify.annotations.Nullable;

/**
 * A* over live blocks, expanding at most so many positions. Holds some ten megabytes of arrays that
 * it uses again for every search, so a thread keeps one; what it finds depends only on the
 * question.
 */
public final class LocalSearch implements ShortRange {
  private static final SearchRequest IDLE =
      SearchRequest.of(Vec3.ZERO, Goal.at(new BlockPos(0, 0, 0)));

  private final Workspace space;
  private final Records records = new Records();
  private final OpenHeap open = new OpenHeap();
  private final Starts starts;
  private final Costs costs = new Costs();

  private SearchRequest request = IDLE;
  private int expanded;
  private float gone;
  private int harm;
  private boolean leftWindow;
  private @Nullable BlockPos unseen;

  // The work behind the step being offered: none for a step on foot.
  private int workTicks;
  private int workChanges;
  private int workPlaced;

  public LocalSearch(BlockClassification blocks) {
    space = new Workspace(blocks);
    starts = new Starts(space.footing, this::start);
  }

  @Override
  public LivePath find(BlockClassification blocks, SearchRequest asked) {
    request = asked;
    expanded = 0;
    leftWindow = false;
    records.clear();
    open.clear();
    look(blocks, Starts.base(asked.journey().from()));
    // Falling from so high up that where it lands is out of sight: look from there instead.
    if (records.count == 0 && unseen != null) look(blocks, unseen);
    return search();
  }

  /** Takes in the blocks around {@code middle}, and where the body sets out from among them. */
  private void look(BlockClassification blocks, BlockPos middle) {
    unseen = null;
    space.open(blocks, middle);
    for (var cell : request.tolls().trail().cells())
      space.window.markTrail(cell.x(), cell.y(), cell.z());
    starts.find(request.journey().from());
  }

  @Override
  public Recheck recheck(BlockClassification blocks, Ahead ahead) {
    space.open(blocks, ahead.from());
    return new PathCheck(space, ahead).run();
  }

  private LivePath search() {
    var goal = request.journey().goal();
    while (!open.isEmpty()) {
      var record = open.pop();
      var cell = records.cell[record];
      if (records.closed[record] || !records.stands(record)) continue;
      if (goal.reached(space.window.x(cell), space.window.y(cell), space.window.z(cell)))
        return path(LivePath.Outcome.COMPLETE, record, new LivePath.Effort(expanded, false));
      if (expanded == request.budget()) return onward();
      records.closed[record] = true;
      expanded++;
      expand(record);
    }
    return leftWindow ? onward() : nearest();
  }

  /** As far as it was worth looking, towards what lies beyond. */
  private LivePath onward() {
    var frontier = new Frontier(records, space.window);
    var record = frontier.open();
    var lessons = frontier.lessons(record, frontier.nearest(request.journey().goal()::apart));
    return partial(record, new LivePath.Effort(expanded, false, lessons));
  }

  /** Everywhere there is to go has been looked at, and the goal is not there. Or nowhere has. */
  private LivePath nearest() {
    var record = new Frontier(records, space.window).nearest(request.journey().goal()::apart);
    return partial(record, new LivePath.Effort(expanded, expanded > 0));
  }

  /** How far the goal is from a cell, as it seems before anything is learned. */
  private double seems(int x, int y, int z) {
    return request.journey().goal().remaining(x, y, z, request.abilities().pace());
  }

  private LivePath partial(int record, LivePath.Effort effort) {
    return record == Records.NONE
        ? new LivePath(LivePath.Outcome.NONE, List.of(), 0, effort)
        : path(LivePath.Outcome.PARTIAL, record, effort);
  }

  private LivePath path(LivePath.Outcome outcome, int record, LivePath.Effort effort) {
    var steps = new Retrace(space, records).to(record);
    return new LivePath(outcome, steps, records.gone[record], effort);
  }

  private void start(BlockPos cell, @Nullable Hop hop, double ticks) {
    var index = space.window.index(cell.x(), cell.y(), cell.z());
    if (index < 0) {
      unseen = cell;
      return;
    }
    if (records.beaten(index, (float) ticks, 0, 0)) return;
    var record = records.add(index, Records.NONE);
    records.hop[record] = hop;
    records.ticks[record] = (float) ticks;
    records.gone[record] = (float) ticks;
    records.changes[record] = Changes.NONE;
    records.placed[record] = 0;
    records.damage[record] = 0;
    await(record, cell.x(), cell.y(), cell.z());
  }

  private void await(int record, int x, int y, int z) {
    var toGo = (float) Math.max(seems(x, y, z), request.journey().lore().ticks(x, y, z));
    records.toGo[record] = toGo;
    open.push(records.gone[record] + toGo, records.gone[record], record);
  }

  private void expand(int record) {
    var cell = records.cell[record];
    var x = space.window.x(cell);
    var y = space.window.y(cell);
    var z = space.window.z(cell);
    space.changes.layAll(records.changes[record]);
    gone = records.gone[record];
    harm = records.damage[record];
    workTicks = 0;
    workChanges = records.changes[record];
    workPlaced = records.placed[record];
    var rules = space.rules.at(x, y, z);
    offer(record, request.abilities().pace().leaps() ? rules.useful(costs) : rules.withoutLeaps());
    var work = request.abilities().work();
    if (work.isPresent()) {
      space.works.at(x, y, z).after(records.changes[record], work.get().blocks() - workPlaced);
      dig(record, work.get());
    }
    space.changes.liftTo(0);
  }

  /** Offers every step the body can dig or build for itself. */
  private void dig(int record, BlockWork work) {
    var works = space.works;
    var changes = space.changes;
    var before = records.placed[record];
    for (var kind = 0; kind < Works.KINDS; kind++) {
      var laid = changes.laid();
      var known = changes.count();
      var kept = false;
      if (works.attempt(kind, work)) {
        workTicks = works.ticks();
        workChanges = works.newest();
        workPlaced = before + works.placed();
        kept = offer(record, works.opened(kind));
      }
      changes.liftTo(laid);
      if (!kept) changes.forget(known);
    }
  }

  /** Takes up whichever steps are the best way yet to where they go; whether any was. */
  private boolean offer(int record, Moves moves) {
    var taken = false;
    for (var move = 0; move < moves.count(); move++) taken |= offer(record, moves, move);
    return taken;
  }

  private boolean offer(int record, Moves moves, int move) {
    var x = moves.x(move);
    var y = moves.y(move);
    var z = moves.z(move);
    var damage = records.damage[record] + moves.damage(move);
    if (damage > request.abilities().injury().most() || unheld(record, moves, move)) return false;
    var index = space.window.index(x, y, z);
    if (index < 0) {
      leftWindow = true;
      records.leaves[record] = true;
      return false;
    }
    var ticks = request.abilities().pace().ticks(moves, move);
    var reached = gone + workTicks + tolled(ticks, moves, move);
    if (records.beaten(index, reached, damage, workPlaced)) return false;
    var next = records.add(index, record);
    records.hop[next] = moves.hop(move);
    records.flight[next] = moves.cost(move);
    records.ticks[next] = ticks + workTicks;
    records.gone[next] = reached;
    records.changes[next] = workChanges;
    records.placed[next] = workPlaced;
    records.damage[next] = damage;
    await(next, x, y, z);
    return true;
  }

  private float tolled(float ticks, Moves moves, int move) {
    return costs.entering(moves.x(move), moves.y(move), moves.z(move), ticks)
        + moves.damage(move) * request.abilities().injury().ticksPerHealth();
  }

  /**
   * Whether a step is a level diagonal between two ladders past a corner that holds nothing up: the
   * map has such steps, and a body that tries one falls, so no planner uses them.
   */
  private boolean unheld(int record, Moves moves, int move) {
    if (moves.hop(move) != Hop.WALK) return false;
    var from = records.cell[record];
    var x = space.window.x(from);
    var y = space.window.y(from);
    var z = space.window.z(from);
    var toX = moves.x(move);
    var toZ = moves.z(move);
    if (toX == x || toZ == z || moves.y(move) != y) return false;
    return space.footing.climbs(x, y, z)
        && space.footing.climbs(toX, y, toZ)
        && !(space.footing.node(toX, y, z) && space.footing.node(x, y, toZ));
  }

  /** What steps cost this body by its pace and its tolls. */
  private final class Costs implements Reckoning {
    @Override
    public float onFoot(int x, int y, int z, float ticks) {
      return entering(x, y, z, ticks * request.abilities().pace().walking());
    }

    @Override
    public float leapPreparation() {
      return request.abilities().pace().leapPreparation();
    }

    @Override
    public boolean beaten(int x, int y, int z, float ticks) {
      var index = space.window.index(x, y, z);
      return index >= 0 && records.beaten(index, gone + ticks, harm, workPlaced);
    }

    float entering(int x, int y, int z, float ticks) {
      var tolls = request.tolls();
      var share = 1 + tolls.whim().at(x, y, z);
      if (tolls.trail().share() > 0 && !space.window.onTrail(x, y, z))
        share += tolls.trail().share();
      return ticks * share + tolls.ground().ticks(x, y, z);
    }
  }
}
