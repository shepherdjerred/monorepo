package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.Arrays;
import java.util.BitSet;

/**
 * Blocks that change: what a battlefield is made of now.
 *
 * <p>One thread, the writer, owns a grid: only it may {@link #set} and {@link #publish}, or read
 * the grid itself. Every other thread calls {@link #now} once for each thing it works out, and
 * reads only the {@link BlockView} it gets, which never changes. Publishing swaps in a whole new
 * view at once, so no reader sees half of a blast.
 *
 * <p>A view shares its {@link Cube}s with the grid. The first change to a cube after a publication
 * copies that cube, and only that one, so a change costs what it touches and not what the
 * battlefield measures.
 */
public final class BlockGrid extends Blocks {

  private static final byte[] EMPTY = filled(Block.AIR.code());

  /** The cubes a view, or another grid, reads too, which must be copied before they change. */
  private final BitSet shared = new BitSet();

  private final long[] changed;
  private long revision;
  private volatile BlockView latest;

  /** Where a grid's blocks come from. */
  @FunctionalInterface
  public interface Source {

    /** What is at a cell inside the bounds. */
    Block at(int x, int y, int z);
  }

  /** Empty space over {@code bounds}. */
  public BlockGrid(GridBounds bounds) {
    this(bounds, CubeLayout.over(bounds));
  }

  private BlockGrid(GridBounds bounds, CubeLayout layout) {
    super(bounds, layout, new byte[layout.count()][]);
    Arrays.fill(cubes, EMPTY);
    changed = new long[cubes.length];
    latest = view();
  }

  /** The blocks of {@code view}, changing separately from here on. */
  public BlockGrid(BlockView view) {
    super(view.bounds(), view.layout, view.cubes.clone());
    changed = view.changes();
    revision = view.revision();
    latest = view();
  }

  /** The blocks {@code source} gives over {@code bounds}, as revision 0. */
  public static BlockGrid of(GridBounds bounds, Source source) {
    var grid = new BlockGrid(bounds);
    var uniform = new byte[Block.CODES][];
    uniform[Block.AIR.code()] = EMPTY;
    for (var n = 0; n < grid.cubes.length; n++) {
      var cube = read(bounds, source, grid.layout.at(n).low());
      var first = Byte.toUnsignedInt(cube[0]);
      if (!uniform(cube)) {
        grid.cubes[n] = cube;
      } else {
        // Sky and rock are most of a battlefield; one cube serves for all that are alike.
        if (uniform[first] == null) uniform[first] = cube;
        grid.cubes[n] = uniform[first];
      }
    }
    grid.latest = grid.view();
    return grid;
  }

  private static byte[] read(GridBounds bounds, Source source, BlockPos low) {
    var cube = filled(Block.AIR.code());
    for (var y = low.y(); y < low.y() + Cube.SIZE; y++) {
      for (var z = low.z(); z < low.z() + Cube.SIZE; z++) {
        for (var x = low.x(); x < low.x() + Cube.SIZE; x++) {
          if (bounds.contains(x, y, z)) {
            cube[CubeLayout.cell(x, y, z)] = source.at(x, y, z).code();
          }
        }
      }
    }
    return cube;
  }

  private static boolean uniform(byte[] cube) {
    for (var code : cube) {
      if (code != cube[0]) return false;
    }
    return true;
  }

  private static byte[] filled(byte code) {
    var cube = new byte[CubeLayout.CELLS];
    Arrays.fill(cube, code);
    return cube;
  }

  /** Puts {@code block} at {@code cell}; says whether that changed anything. */
  public boolean set(BlockPos cell, Block block) {
    if (!bounds().contains(cell)) throw new IllegalArgumentException("outside bounds: " + cell);
    var cube = layout.cube(cell.x(), cell.y(), cell.z());
    var index = CubeLayout.cell(cell.x(), cell.y(), cell.z());
    var code = block.code();
    if (cubes[cube][index] == code) return false;
    if (shared.get(cube)) {
      cubes[cube] = cubes[cube].clone();
      shared.clear(cube);
    }
    cubes[cube][index] = code;
    revision++;
    changed[cube] = revision;
    return true;
  }

  /** How many changes have been made, published or not. */
  public long revision() {
    return revision;
  }

  /** Lets readers see every change made so far; returns what they see. */
  public BlockView publish() {
    if (latest.revision() != revision) latest = view();
    return latest;
  }

  private BlockView view() {
    shared.set(0, cubes.length);
    return new BlockView(this, cubes.clone(), changed.clone(), revision);
  }

  /** The blocks as last published. Any thread may ask. */
  public BlockView now() {
    return latest;
  }
}
