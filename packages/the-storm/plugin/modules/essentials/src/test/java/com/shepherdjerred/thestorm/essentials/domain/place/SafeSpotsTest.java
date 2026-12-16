package com.shepherdjerred.thestorm.essentials.domain.place;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.essentials.domain.place.SafeSpots.BlockPos;
import com.shepherdjerred.thestorm.essentials.domain.place.SafeSpots.Ground;
import com.shepherdjerred.thestorm.essentials.domain.place.SafeSpots.HeightRange;
import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class SafeSpotsTest {

  static final HeightRange RANGE = new HeightRange(-64, 320);

  /** A single column at x = z = 0; unset blocks are open air. */
  static final class Column implements SafeSpots.BlockView {
    final Map<Integer, Ground> blocks = new HashMap<>();

    Column set(int y, Ground ground) {
      blocks.put(y, ground);
      return this;
    }

    Column fill(int from, int to, Ground ground) {
      for (var y = from; y <= to; y++) {
        blocks.put(y, ground);
      }
      return this;
    }

    @Override
    public Ground at(int x, int y, int z) {
      return blocks.getOrDefault(y, Ground.OPEN);
    }
  }

  static BlockPos at(int y) {
    return new BlockPos(0, y, 0);
  }

  @Test
  void standingOnAFloorWithTwoOpenBlocksIsSafe() {
    var column = new Column().set(63, Ground.FLOOR);

    assertThat(SafeSpots.isSafe(column, RANGE, at(64))).isTrue();
  }

  @Test
  void noFloorIsUnsafe() {
    assertThat(SafeSpots.isSafe(new Column(), RANGE, at(64))).isFalse();
  }

  @Test
  void aBlockedBodyOrHeadIsUnsafe() {
    assertThat(SafeSpots.isSafe(new Column().fill(63, 64, Ground.FLOOR), RANGE, at(64))).isFalse();
    assertThat(
            SafeSpots.isSafe(
                new Column().set(63, Ground.FLOOR).set(65, Ground.FLOOR), RANGE, at(64)))
        .isFalse();
  }

  @Test
  void hazardsAreNeitherFloorNorSpace() {
    assertThat(SafeSpots.isSafe(new Column().set(63, Ground.HAZARD), RANGE, at(64))).isFalse();
    assertThat(
            SafeSpots.isSafe(
                new Column().set(63, Ground.FLOOR).set(64, Ground.HAZARD), RANGE, at(64)))
        .isFalse();
    assertThat(
            SafeSpots.isSafe(
                new Column().set(63, Ground.FLOOR).set(65, Ground.HAZARD), RANGE, at(64)))
        .isFalse();
  }

  @Test
  void theWorldsEdgesAreUnsafe() {
    var bottom = new Column().set(-64, Ground.FLOOR);
    assertThat(SafeSpots.isSafe(bottom, RANGE, at(-63))).isTrue();
    assertThat(SafeSpots.isSafe(bottom, RANGE, at(-64))).isFalse();
    assertThat(SafeSpots.isSafe(new Column(), RANGE, at(-200))).isFalse();

    var top = new Column().set(317, Ground.FLOOR);
    assertThat(SafeSpots.isSafe(top, RANGE, at(318))).isTrue();
    assertThat(SafeSpots.isSafe(new Column().set(318, Ground.FLOOR), RANGE, at(319))).isFalse();
  }

  @Test
  void findKeepsASafeDestination() {
    var column = new Column().set(63, Ground.FLOOR);

    assertThat(SafeSpots.find(column, RANGE, at(64))).contains(at(64));
  }

  @Test
  void findLiftsAPlayerOutOfTheGround() {
    var column = new Column().fill(50, 66, Ground.FLOOR);

    assertThat(SafeSpots.find(column, RANGE, at(64))).contains(at(67));
  }

  @Test
  void findLowersAPlayerOntoTheGround() {
    var column = new Column().fill(50, 60, Ground.FLOOR);

    assertThat(SafeSpots.find(column, RANGE, at(66))).contains(at(61));
  }

  @Test
  void findPrefersTheNearerSpotAndUpOnATie() {
    var column = new Column().set(60, Ground.FLOOR).set(64, Ground.FLOOR);

    // Feet at 63 have no floor; 65 (on 64) and 61 (on 60) are both two away.
    assertThat(SafeSpots.find(column, RANGE, at(63))).contains(at(65));
  }

  @Test
  void findSearchesTheWholeOriginalColumn() {
    var column = new Column().set(50, Ground.FLOOR);

    assertThat(SafeSpots.find(column, RANGE, at(64))).contains(at(51));
  }

  @Test
  void findUsesANearbyColumnWhenTheOriginalHasNoSafeSpace() {
    SafeSpots.BlockView columns =
        (x, y, z) -> x == 1 && z == 0 && y == 63 ? Ground.FLOOR : Ground.OPEN;

    assertThat(SafeSpots.find(columns, RANGE, at(64))).contains(new BlockPos(1, 64, 0));
  }

  @Test
  void findPrefersAdjacentTunnelOverHighCavernInOriginalColumn() {
    var nether = new HeightRange(0, 128);
    // Original column (0, *, 0): lava at y=15, solid netherrack y=16..97, open cavern above y=97.
    // Adjacent column (1, *, 0): dry strip-mine tunnel with floor at y=14 and open air y=15..16.
    var overrides =
        Map.of(
            new BlockPos(0, 15, 0), Ground.HAZARD,
            new BlockPos(1, 15, 0), Ground.OPEN,
            new BlockPos(1, 16, 0), Ground.OPEN);
    SafeSpots.BlockView tunnel =
        (x, y, z) ->
            overrides.getOrDefault(new BlockPos(x, y, z), y <= 97 ? Ground.FLOOR : Ground.OPEN);

    assertThat(SafeSpots.find(tunnel, nether, new BlockPos(0, 15, 0)))
        .contains(new BlockPos(1, 15, 0));
  }

  @Test
  void findPrefersNearbyShoreOverHighOverhangingCeiling() {
    var nether = new HeightRange(0, 128);
    // Lava ocean up to y=31, overhanging ceiling safe at y=72, shore 5 blocks away at (5, 32, 0).
    SafeSpots.BlockView lavaSea =
        (x, y, z) -> {
          if (x == 5 && z == 0 && y == 31) return Ground.FLOOR;
          if (y <= 31) return Ground.HAZARD;
          if (y == 71) return Ground.FLOOR;
          return Ground.OPEN;
        };

    assertThat(SafeSpots.find(lavaSea, nether, new BlockPos(0, 32, 0)))
        .contains(new BlockPos(5, 32, 0));
  }

  @Test
  void findPrefersAdjacentHorizontalSpotOverLargerVerticalJump() {
    // Original column safe at y=17 (dy=+2, d^2=4); adjacent column safe at y=15 (dx=1, d^2=1).
    SafeSpots.BlockView view =
        (x, y, z) -> {
          if (x == 0 && z == 0) {
            return y <= 16 ? Ground.FLOOR : Ground.OPEN;
          }
          if (x == 1 && z == 0) {
            return y <= 14 ? Ground.FLOOR : Ground.OPEN;
          }
          return Ground.FLOOR;
        };

    assertThat(SafeSpots.find(view, RANGE, new BlockPos(0, 15, 0)))
        .contains(new BlockPos(1, 15, 0));
  }

  @Test
  void findPrefersOriginalColumnOnExactDistanceTie() {
    // (0, 16, 0) has d^2=1, horizSq=0; (1, 15, 0) has d^2=1, horizSq=1.
    SafeSpots.BlockView view =
        (x, y, z) -> {
          if (x == 0 && z == 0) {
            return y <= 15 ? Ground.FLOOR : Ground.OPEN;
          }
          if (x == 1 && z == 0) {
            return y <= 14 ? Ground.FLOOR : Ground.OPEN;
          }
          return Ground.FLOOR;
        };

    assertThat(SafeSpots.find(view, RANGE, new BlockPos(0, 15, 0)))
        .contains(new BlockPos(0, 16, 0));
  }

  @Test
  void findNeverSendsAPlayerIntoLavaOrTheVoid() {
    var lavaLake = new Column().fill(50, 63, Ground.HAZARD);
    assertThat(SafeSpots.find(lavaLake, RANGE, at(64))).isEmpty();
    assertThat(SafeSpots.find(new Column(), RANGE, at(-60))).isEmpty();
  }

  @Test
  void blockPositionsFloorCoordinates() {
    assertThat(BlockPos.of(new Position("world", -0.5, 64.99, 3.2, 0, 0)))
        .isEqualTo(new BlockPos(-1, 64, 3));
  }

  @Test
  void heightRangesMustBeOrdered() {
    assertThatThrownBy(() -> new HeightRange(10, 10)).isInstanceOf(IllegalArgumentException.class);
  }
}
