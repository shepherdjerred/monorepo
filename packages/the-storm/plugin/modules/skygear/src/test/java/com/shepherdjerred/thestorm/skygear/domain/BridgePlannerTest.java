package com.shepherdjerred.thestorm.skygear.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.skygear.domain.BridgePlanner.Problem;
import com.shepherdjerred.thestorm.skygear.domain.BridgePlanner.Span;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class BridgePlannerTest {

  private static final GearConfig.BridgeParts PARTS =
      new GearConfig.BridgeParts("minecraft:spruce_slab", "minecraft:spruce_fence");

  private static final Cell NEAR = new Cell(0, 64, 0);

  private final Set<Cell> ground = new HashSet<>();

  private Result<List<Piece>, Problem> plan(Cell far, int longest) {
    ground.add(NEAR);
    ground.add(far);
    return new BridgePlanner(PARTS, at -> !ground.contains(at)).plan(new Span(NEAR, far), longest);
  }

  private List<Piece> bridge(Cell far, int longest) {
    return switch (plan(far, longest)) {
      case Result.Ok<List<Piece>, Problem>(var pieces) -> pieces;
      case Result.Err<List<Piece>, Problem>(var problem) -> throw new AssertionError(problem);
    };
  }

  private static Problem problem(Result<List<Piece>, Problem> plan) {
    return switch (plan) {
      case Result.Ok<List<Piece>, Problem>(var pieces) -> throw new AssertionError(pieces);
      case Result.Err<List<Piece>, Problem>(var problem) -> problem;
    };
  }

  @ParameterizedTest
  @CsvSource({
    "17, 0, 0",
    "-17, 0, 0",
    "0, 0, 17",
    "0, 0, -33",
    "49, 24, 0",
    "49, -24, 0",
    "20, 7, 20",
    "-30, -11, 13",
    "5, 2, -40",
    "49, 3, 48",
    "2, 0, 0",
    "3, 1, 2"
  })
  void aBridgeCanBeWalkedFromEdgeToEdgeWithoutJumpingOrFallingOff(int x, int y, int z) {
    var far = NEAR.plus(x, y, z);
    var pieces = bridge(far, 48);
    var floors = new HashMap<Cell, Double>();
    var rails = new HashSet<Cell>();
    for (var piece : pieces) {
      if (piece.data().contains("slab")) {
        floors.put(piece.at(), piece.at().y() + (piece.data().contains("top") ? 1.0 : 0.5));
      } else {
        rails.add(piece.at());
      }
    }
    assertThat(pieces).extracting(Piece::at).doesNotHaveDuplicates();

    var walked = walk(floors, rails, far);

    assertThat(walked.reachedFar()).isTrue();
    assertThat(walked.openSides()).isEmpty();
  }

  private record Walk(boolean reachedFar, Set<Cell> openSides) {}

  private static final List<Cell> STEPS =
      List.of(new Cell(1, 0, 0), new Cell(-1, 0, 0), new Cell(0, 0, 1), new Cell(0, 0, -1));

  /**
   * Walks the bridge a block at a time in the four directions, stepping at most half a block up or
   * down and never into a rail. Collects the places a walker could step off into the air.
   */
  private static Walk walk(Map<Cell, Double> floors, Set<Cell> rails, Cell far) {
    var surfaces = new HashMap<>(floors);
    surfaces.put(NEAR, NEAR.y() + 1.0);
    surfaces.put(far, far.y() + 1.0);
    var open = new HashSet<Cell>();
    var seen = new HashSet<Cell>(List.of(NEAR));
    var next = new ArrayDeque<Cell>(List.of(NEAR));
    while (!next.isEmpty()) {
      var here = next.remove();
      for (var step : STEPS) {
        var landing = landing(surfaces, here, step);
        if (railed(surfaces, rails, here, step)
            || landing.filter(cell -> rails.contains(cell.plus(0, 1, 0))).isPresent()) {
          continue;
        }
        landing.filter(seen::add).ifPresent(next::add);
        if (landing.isEmpty()) {
          open.add(here);
        }
      }
    }
    return new Walk(seen.contains(far), besideTheEnds(open, far));
  }

  private static double height(Map<Cell, Double> surfaces, Cell at) {
    return Objects.requireNonNull(surfaces.get(at));
  }

  private static Optional<Cell> landing(Map<Cell, Double> surfaces, Cell here, Cell step) {
    return IntStream.rangeClosed(-1, 1)
        .mapToObj(up -> here.plus(step.x(), up, step.z()))
        .filter(surfaces::containsKey)
        .filter(cell -> Math.abs(height(surfaces, cell) - height(surfaces, here)) <= 0.5)
        .findFirst();
  }

  private static boolean railed(Map<Cell, Double> surfaces, Set<Cell> rails, Cell here, Cell step) {
    var feet = (int) Math.floor(height(surfaces, here));
    return rails.contains(new Cell(here.x() + step.x(), feet, here.z() + step.z()));
  }

  /** The first and last row touch the land, which is wider than one block in the real world. */
  private static Set<Cell> besideTheEnds(Set<Cell> open, Cell far) {
    return open.stream()
        .filter(cell ->
            !cell.equals(NEAR) && !cell.equals(far) && !nextTo(cell, NEAR) && !nextTo(cell, far))
        .collect(Collectors.toUnmodifiableSet());
  }

  private static boolean nextTo(Cell cell, Cell end) {
    return Math.abs(cell.x() - end.x()) <= 2 && Math.abs(cell.z() - end.z()) <= 2;
  }

  @Test
  void aGapAsWideAsTheBridgeIsSpannedAndOneMoreIsNot() {
    assertThat(bridge(NEAR.plus(17, 0, 0), 16)).isNotEmpty();
    assertThat(problem(plan(NEAR.plus(18, 0, 0), 16))).isEqualTo(Problem.TOO_FAR);
  }

  @Test
  void aBridgeIsNeverSteeperThanHalfABlockAStep() {
    assertThat(problem(plan(NEAR.plus(10, 6, 0), 16))).isEqualTo(Problem.TOO_STEEP);
  }

  @Test
  void neighboursNeedNoBridge() {
    assertThat(problem(plan(NEAR.plus(1, 0, 0), 16))).isEqualTo(Problem.NO_GAP);
  }

  @Test
  void solidGroundAllTheWayNeedsNoBridge() {
    for (var x = 1; x < 6; x++) {
      ground.add(NEAR.plus(x, 0, 0));
    }

    assertThat(problem(plan(NEAR.plus(6, 0, 0), 16))).isEqualTo(Problem.NO_GAP);
  }

  @Test
  void groundAtTheEdgesIsKeptAndTheBridgeStartsAfterIt() {
    ground.add(NEAR.plus(1, 0, 0));
    ground.add(NEAR.plus(9, 0, 0));
    ground.add(NEAR.plus(9, 0, 1));

    var pieces = bridge(NEAR.plus(10, 0, 0), 16);

    assertThat(pieces).extracting(Piece::at).doesNotContainAnyElementsOf(ground);
    assertThat(pieces).extracting(piece -> piece.at().x()).contains(2, 8).doesNotContain(1, 9);
  }

  @Test
  void aTreeInTheWayStopsTheBridge() {
    ground.add(NEAR.plus(5, 2, 0));

    assertThat(problem(plan(NEAR.plus(10, 0, 0), 16))).isEqualTo(Problem.BLOCKED);
  }

  @Test
  void rockBesideTheBridgeIsLeftAloneAndNotReplaced() {
    var rock = NEAR.plus(5, 0, 1);
    ground.add(rock);

    assertThat(bridge(NEAR.plus(10, 0, 0), 16)).extracting(Piece::at).doesNotContain(rock);
  }

  @Test
  void railsJoinTheirNeighbours() {
    var pieces = bridge(NEAR.plus(10, 0, 0), 16);

    assertThat(pieces)
        .contains(
            new Piece(
                NEAR.plus(5, 1, 1),
                "minecraft:spruce_fence[east=true,north=false,south=false,west=true]"));
  }
}
