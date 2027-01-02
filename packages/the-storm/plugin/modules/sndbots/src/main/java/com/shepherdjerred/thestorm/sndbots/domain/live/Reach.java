package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.Cube;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Everywhere a body could get to on foot from one place, as the blocks were at one moment. It is
 * all of it or, if the flood was to stop at a goal and came to it, enough to say so.
 */
public final class Reach {
  private static final int MASK = Cube.SIZE - 1;

  /** How far from where a body stands a block can matter to its next step, in cubes. */
  private static final int NEXT = 1;

  /** How far across from a cell the blocks can matter to a step out of it: the longest leap. */
  private static final int SPAN = 5;

  private final BlockView seen;
  private final int most;

  // For each cell, one more than the least health it costs to get there; 0 if nothing does.
  private final Map<Cube, byte[]> cubes = new HashMap<>();
  private Cube latest = new Cube(Integer.MIN_VALUE, 0, 0);
  private byte[] cells = new byte[0];
  private int count;
  private boolean exact = true;
  private boolean met;

  /**
   * @param seen the blocks
   * @param most the most health the falls of one way may cost
   */
  Reach(BlockView seen, int most) {
    this.seen = seen;
    this.most = most;
  }

  /** The same cells, for the blocks of {@code now}. */
  Reach over(BlockView now) {
    var copy = new Reach(now, most);
    cubes.forEach((cube, known) -> copy.cubes.put(cube, known.clone()));
    copy.count = count;
    copy.exact = exact;
    return copy;
  }

  /** Steps out of some cells it came to have changed, and it keeps what they led to. */
  void loosen() {
    exact = false;
  }

  /** Whether there is a way to every cell in it. If not, there was one once. */
  public boolean exact() {
    return exact;
  }

  /** The most health the falls of one way may cost. */
  int most() {
    return most;
  }

  private static int index(int x, int y, int z) {
    return ((((y & MASK) << Cube.BITS) | (z & MASK)) << Cube.BITS) | (x & MASK);
  }

  private static Cube cube(int x, int y, int z) {
    return new Cube(x >> Cube.BITS, y >> Cube.BITS, z >> Cube.BITS);
  }

  /**
   * Notes a way to a cell that costs {@code harm}; false if one as cheap was known, or if it is
   * beyond the blocks, as a body that a flood is to start from may be.
   */
  boolean add(BlockPos cell, int harm) {
    if (harm > most || !seen.bounds().contains(cell)) return false;
    var x = cell.x();
    var y = cell.y();
    var z = cell.z();
    if (latest.x() != x >> Cube.BITS
        || latest.y() != y >> Cube.BITS
        || latest.z() != z >> Cube.BITS) {
      latest = cube(x, y, z);
      cells = cubes.computeIfAbsent(latest, fresh -> new byte[Cube.SIZE * Cube.SIZE * Cube.SIZE]);
    }
    var index = index(x, y, z);
    var known = cells[index];
    if (known != 0 && known <= harm + 1) return false;
    if (known == 0) count++;
    cells[index] = (byte) (harm + 1);
    return true;
  }

  /** Forgets a cell it came to, where nobody can be any more. */
  void drop(BlockPos cell) {
    var known = cubes.get(Cube.of(cell));
    if (known == null) return;
    known[index(cell.x(), cell.y(), cell.z())] = 0;
    count--;
  }

  void meets() {
    met = true;
  }

  /** The least health getting to a cell costs; empty if there is no way. */
  public Optional<Integer> harm(BlockPos cell) {
    var known = known(cell.x(), cell.y(), cell.z());
    return known == 0 ? Optional.empty() : Optional.of(known - 1);
  }

  public boolean contains(int x, int y, int z) {
    return known(x, y, z) != 0;
  }

  int known(int x, int y, int z) {
    if (!seen.bounds().contains(x, y, z)) return 0;
    var cube = cubes.get(cube(x, y, z));
    return cube == null ? 0 : cube[index(x, y, z)];
  }

  /** Whether it came to the goal it was to stop at. */
  public boolean met() {
    return met;
  }

  /** The cells it came to. There may be very many. */
  public List<BlockPos> cells() {
    var all = new ArrayList<BlockPos>();
    for (var cube : cubes.keySet())
      for (var n = 0; n < Cube.SIZE * Cube.SIZE * Cube.SIZE; n++) {
        var cell = within(cube, n);
        if (contains(cell.x(), cell.y(), cell.z())) all.add(cell);
      }
    return all;
  }

  /** The cell of {@code cube} that is at {@code index}. */
  private static BlockPos within(Cube cube, int index) {
    return cube.low().offset(index & MASK, index >> (2 * Cube.BITS), (index >> Cube.BITS) & MASK);
  }

  /** How many cells it came to. */
  public int count() {
    return count;
  }

  /**
   * Whether a body at {@code feet} that can afford {@code harm} can get nowhere that is not in
   * here, so that this answers for it as well.
   */
  public boolean speaksFor(Vec3 feet, int harm) {
    var cell = Starts.base(feet);
    return !met && harm <= most && known(cell.x(), cell.y(), cell.z()) == 1;
  }

  /** Whether any cell it came to is at {@code goal}. */
  public boolean leadsTo(Goal goal) {
    return cubes.keySet().stream()
        .filter(cube -> near(cube, goal))
        .anyMatch(cube -> leadsTo(goal, cube));
  }

  private static boolean near(Cube cube, Goal goal) {
    var middle = cube.low().offset(Cube.SIZE / 2, Cube.SIZE / 2, Cube.SIZE / 2);
    return goal.apart(middle.x(), middle.y(), middle.z()) <= Cube.SIZE;
  }

  private boolean leadsTo(Goal goal, Cube cube) {
    var low = cube.low();
    for (var y = low.y(); y < low.y() + Cube.SIZE; y++)
      for (var z = low.z(); z < low.z() + Cube.SIZE; z++)
        for (var x = low.x(); x < low.x() + Cube.SIZE; x++)
          if (goal.reached(x, y, z) && contains(x, y, z)) return true;
    return false;
  }

  /** The cell nearest to a body at {@code feet} that costs no health to get to, if any does. */
  public Optional<BlockPos> nearest(Vec3 feet) {
    var place = Starts.base(feet);
    var best = Optional.<BlockPos>empty();
    var least = Long.MAX_VALUE;
    for (var cube : cubes.keySet()) {
      var low = cube.low();
      if (squared(place, low, Cube.SIZE - 1) >= least) continue;
      for (var n = 0; n < Cube.SIZE * Cube.SIZE * Cube.SIZE; n++) {
        var cell = within(cube, n);
        var far = squared(place, cell, 0);
        if (far >= least || known(cell.x(), cell.y(), cell.z()) != 1) continue;
        best = Optional.of(cell);
        least = far;
      }
    }
    return best;
  }

  /** How far it is to a cube whose sides are {@code side} longer than one block, squared. */
  private static long squared(BlockPos place, BlockPos low, int side) {
    long x = (long) place.x() - Math.clamp(place.x(), low.x(), low.x() + side);
    long y = (long) place.y() - Math.clamp(place.y(), low.y(), low.y() + side);
    long z = (long) place.z() - Math.clamp(place.z(), low.z(), low.z() + side);
    return x * x + y * y + z * z;
  }

  /** Whether it came to anywhere about {@code feet}. */
  public boolean spans(Vec3 feet) {
    return cubes.containsKey(Cube.of(Starts.base(feet)));
  }

  /**
   * Whether nothing has changed by {@code now} that could make a difference to it, be it where it
   * came to or the walls and drops it stopped at. If not, {@link Flood#again} says what difference.
   */
  public boolean holds(BlockView now) {
    return now.changedSince(seen.revision()).stream().noneMatch(this::beside);
  }

  /** At any height: a fall may end any way down, and a swim any way up. */
  private boolean beside(Cube changed) {
    for (var cube : cubes.keySet())
      if (Math.abs(cube.x() - changed.x()) <= NEXT && Math.abs(cube.z() - changed.z()) <= NEXT)
        return true;
    return false;
  }

  /**
   * The cells it came to from which a step may not be what it was, as the blocks are now. Empty if
   * there are more than {@code limit}.
   */
  Optional<List<BlockPos>> unsettled(BlockView now, int limit) {
    var columns = new HashSet<Column>();
    for (var cube : now.changedSince(seen.revision()))
      if (beside(cube)) for (var column : changed(cube, now)) columns.addAll(column.around());
    var cells = new ArrayList<BlockPos>();
    for (var column : columns) {
      collect(column, cells);
      if (cells.size() > limit) return Optional.empty();
    }
    return Optional.of(cells);
  }

  private record Column(int x, int z) {
    List<Column> around() {
      var around = new ArrayList<Column>();
      for (var dx = -SPAN; dx <= SPAN; dx++)
        for (var dz = -SPAN; dz <= SPAN; dz++) around.add(new Column(x + dx, z + dz));
      return around;
    }
  }

  private List<Column> changed(Cube cube, BlockView now) {
    var low = cube.low();
    var columns = new ArrayList<Column>();
    for (var x = low.x(); x < low.x() + Cube.SIZE; x++)
      for (var z = low.z(); z < low.z() + Cube.SIZE; z++)
        if (differs(new BlockPos(x, low.y(), z), now)) columns.add(new Column(x, z));
    return columns;
  }

  private boolean differs(BlockPos bottom, BlockView now) {
    for (var rise = 0; rise < Cube.SIZE; rise++) {
      var cell = bottom.offset(0, rise, 0);
      if (!seen.at(cell).equals(now.at(cell))) return true;
    }
    return false;
  }

  private void collect(Column column, List<BlockPos> cells) {
    var low = seen.bounds().origin().y();
    for (var y = low; y < low + seen.bounds().sizeY(); y++)
      if (contains(column.x(), y, column.z())) cells.add(new BlockPos(column.x(), y, column.z()));
  }
}
