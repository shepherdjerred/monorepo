package com.shepherdjerred.thestorm.skygear.domain;

import com.shepherdjerred.thestorm.core.result.Result;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;

/**
 * Lays a rope bridge between two blocks: a floor three wide with a rail along both sides, climbing
 * by half blocks so it can be walked without jumping, and drifting sideways when the far edge is
 * not straight ahead. Only open air is ever used.
 */
public final class BridgePlanner {

  /** Why no bridge fits. */
  public enum Problem {
    /** The two blocks are next to each other, or everything between them is ground. */
    NO_GAP,
    TOO_FAR,
    TOO_STEEP,
    /** Something stands where a person would walk. */
    BLOCKED
  }

  /**
   * What to span.
   *
   * @param from the ground block at the near end
   * @param to the ground block at the far end
   */
  public record Span(Cell from, Cell to) {}

  private static final int HEADROOM = 2;

  private final GearConfig.BridgeParts parts;
  private final Predicate<Cell> open;

  /**
   * What the world looks like to the planner.
   *
   * @param open whether a block is air
   */
  public BridgePlanner(GearConfig.BridgeParts parts, Predicate<Cell> open) {
    this.parts = parts;
    this.open = open;
  }

  /**
   * One step along the bridge.
   *
   * @param along steps from the near end
   * @param low the rail on one side, sideways from the near end
   * @param high the rail on the other side
   * @param halves the floor's height above the near ground, in half blocks
   */
  private record Row(int along, int low, int high, int halves) {}

  /** The bridge's blocks for a gap of at most {@code longest} blocks. */
  public Result<List<Piece>, Problem> plan(Span span, int longest) {
    var course = Course.of(span);
    if (course.length() - 1 > longest) {
      return Result.err(Problem.TOO_FAR);
    }
    if (Math.abs(course.climb()) * 2 > course.length()) {
      return Result.err(Problem.TOO_STEEP);
    }
    var first = 1;
    var last = course.length() - 1;
    while (first <= last && !open.test(course.middle(first))) {
      first++;
    }
    while (last >= first && !open.test(course.middle(last))) {
      last--;
    }
    if (first > last) {
      return Result.err(Problem.NO_GAP);
    }
    var floor = new ArrayList<Piece>();
    var rails = new HashSet<Cell>();
    for (var along = first; along <= last; along++) {
      var row = course.row(along);
      if (!walkable(course, row)) {
        return Result.err(Problem.BLOCKED);
      }
      lay(course, row, floor, rails);
    }
    rails.forEach(rail -> floor.add(new Piece(rail, fence(rail, rails))));
    return Result.ok(List.copyOf(floor));
  }

  private boolean walkable(Course course, Row row) {
    for (var side = row.low() + 1; side < row.high(); side++) {
      var ground = course.floor(row, side);
      for (var up = 0; up <= HEADROOM; up++) {
        if (!open.test(ground.plus(0, up, 0))) {
          return false;
        }
      }
    }
    return true;
  }

  private void lay(Course course, Row row, List<Piece> floor, Set<Cell> rails) {
    var slab = parts.slab() + "[type=" + (row.halves() % 2 == 0 ? "top" : "bottom") + "]";
    for (var side = row.low(); side <= row.high(); side++) {
      var ground = course.floor(row, side);
      if (!open.test(ground)) {
        continue;
      }
      floor.add(new Piece(ground, slab));
      var above = ground.plus(0, 1, 0);
      if ((side == row.low() || side == row.high()) && open.test(above)) {
        rails.add(above);
      }
    }
  }

  private String fence(Cell at, Set<Cell> rails) {
    return parts.fence()
        + "[east="
        + rails.contains(at.plus(1, 0, 0))
        + ",north="
        + rails.contains(at.plus(0, 0, -1))
        + ",south="
        + rails.contains(at.plus(0, 0, 1))
        + ",west="
        + rails.contains(at.plus(-1, 0, 0))
        + "]";
  }

  /**
   * The line a bridge follows, along whichever axis is longer.
   *
   * @param east whether that axis is x
   * @param along blocks to go along it, negative for west or north
   * @param slant the far end's sideways offset and height
   */
  private record Course(Cell from, boolean east, int along, Slant slant) {

    private record Slant(int drift, int climb) {}

    static Course of(Span span) {
      var dx = span.to().x() - span.from().x();
      var dz = span.to().z() - span.from().z();
      var east = Math.abs(dx) >= Math.abs(dz);
      var climb = span.to().y() - span.from().y();
      return new Course(span.from(), east, east ? dx : dz, new Slant(east ? dz : dx, climb));
    }

    int length() {
      return Math.abs(along);
    }

    int climb() {
      return slant.climb();
    }

    private int side(int step) {
      return (int) Math.round((double) step * slant.drift() / length());
    }

    Row row(int step) {
      var here = side(step);
      var before = side(step - 1);
      var after = side(step + 1);
      return new Row(
          step,
          Math.min(here, Math.min(before, after)) - 1,
          Math.max(here, Math.max(before, after)) + 1,
          (int) Math.round(2.0 * step * slant.climb() / length()));
    }

    Cell middle(int step) {
      return floor(row(step), side(step));
    }

    /** The slab {@code sideways} blocks from the near end's line. */
    Cell floor(Row row, int sideways) {
      var forward = Integer.signum(along) * row.along();
      // An even height is the top of a slab one block lower; an odd one is a bottom slab.
      var up = row.halves() % 2 == 0 ? row.halves() / 2 : Math.floorDiv(row.halves(), 2) + 1;
      return east ? from.plus(forward, up, sideways) : from.plus(sideways, up, forward);
    }
  }
}
