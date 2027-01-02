package com.shepherdjerred.thestorm.sndbots.domain.map;

/**
 * Where a body can be: which cells it fits, stands, hangs or floats in. Shared by the baked graph
 * and the live search, and read from whatever cells each supplies.
 */
public final class Footing {

  /** No such height. */
  public static final int NONE = Integer.MIN_VALUE;

  /** The cells to walk on. */
  public interface Cells {

    /** The {@link CellCode} at world coordinates; {@link CellCode#OUTSIDE} where there is none. */
    int at(int x, int y, int z);

    /** Whether a submerged cell is kept as a stop even if no rule asks for one there. */
    default boolean stop(int x, int y, int z) {
      return false;
    }
  }

  private final Cells cells;

  public Footing(Cells cells) {
    this.cells = cells;
  }

  public int at(int x, int y, int z) {
    return cells.at(x, y, z);
  }

  public boolean passable(int x, int y, int z) {
    return (cells.at(x, y, z) & CellCode.BLOCKS) == 0;
  }

  public boolean standable(int x, int y, int z) {
    return (cells.at(x, y, z) & CellCode.STANDABLE) != 0;
  }

  public boolean swims(int x, int y, int z) {
    return (cells.at(x, y, z) & CellCode.SWIM) != 0;
  }

  public boolean climbs(int x, int y, int z) {
    return (cells.at(x, y, z) & CellCode.CLIMB) != 0;
  }

  /** Whether a body can be in the cell: it and the one above are passable. */
  public boolean fits(int x, int y, int z) {
    return passable(x, y, z) && passable(x, y + 1, z);
  }

  /**
   * Whether a body can stop in the cell: it fits, and something holds it, be it a standable block
   * below, a ladder in the cell, or water where a swimmer stops.
   */
  public boolean node(int x, int y, int z) {
    var cell = cells.at(x, y, z);
    if ((cell & CellCode.BLOCKS) != 0 || !passable(x, y + 1, z)) return false;
    if ((cell & CellCode.SWIM) != 0) return swimmerStops(x, y, z);
    return (cell & CellCode.CLIMB) != 0 || standable(x, y - 1, z);
  }

  /**
   * Twice how far the feet of a body stopped here are above the cell's floor: 0, or -1 on a slab.
   */
  public int halfOffset(int x, int y, int z) {
    return CellCode.is(cells.at(x, y - 1, z), BlockShape.SLAB_BOTTOM) && !swims(x, y, z) ? -1 : 0;
  }

  /** Whether a swimmer fits in the cell. */
  public boolean floats(int x, int y, int z) {
    return swims(x, y, z) && passable(x, y + 1, z);
  }

  /**
   * Whether a swimmer stops in a submerged cell. Most of a column of water is only swum through:
   * the stops are its top and bottom, the heights where it starts or stops touching the water
   * beside it, and those level with or one off the land beside it.
   */
  private boolean swimmerStops(int x, int y, int z) {
    return !floats(x, y - 1, z)
        || !floats(x, y + 1, z)
        || meets(x + 1, y, z)
        || meets(x - 1, y, z)
        || meets(x, y, z + 1)
        || meets(x, y, z - 1)
        || cells.stop(x, y, z);
  }

  private boolean meets(int x, int y, int z) {
    if (floats(x, y, z) && (!floats(x, y - 1, z) || !floats(x, y + 1, z))) return true;
    return land(x, y, z) || land(x, y - 1, z) || land(x, y + 1, z);
  }

  /** A dry cell a body climbs out into. Ground just below the map counts, as it always has. */
  private boolean land(int x, int y, int z) {
    var cell = cells.at(x, y, z);
    if ((cell & (CellCode.SWIM | CellCode.BLOCKS)) != 0 || !passable(x, y + 1, z)) return false;
    return (cell & CellCode.CLIMB) != 0 || (cells.at(x, y - 1, z) & CellCode.HOLDS) != 0;
  }

  /** The next stop up ({@code way} 1) or down (-1) the same water, or {@link #NONE}. */
  public int nextStop(int x, int y, int z, int way) {
    if (!floats(x, y, z)) return NONE;
    for (var height = y + way; floats(x, height, z); height += way)
      if (swimmerStops(x, height, z)) return height;
    return NONE;
  }

  /**
   * Whether water breaks a fall onto the cell: it is submerged and no cell around it is a rim, a
   * dry block a body can stand on top of, as {@link NavGraph#cushions} explains.
   */
  public boolean cushions(int x, int y, int z) {
    if (!swims(x, y, z)) return false;
    for (var dx = -1; dx <= 1; dx++)
      for (var dz = -1; dz <= 1; dz++)
        if (!swims(x + dx, y, z + dz) && node(x + dx, y + 1, z + dz)) return false;
    return true;
  }
}
