package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.live.Flood;
import com.shepherdjerred.thestorm.sndbots.domain.live.Goal;
import com.shepherdjerred.thestorm.sndbots.domain.live.Reach;
import com.shepherdjerred.thestorm.sndbots.domain.live.SearchRequest;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.ArrayList;
import org.junit.jupiter.api.Test;

/** Bots that wait together on a field with a wall across it. */
final class StandsTest {
  private static final BlockPos NEAREST = new BlockPos(14, 1, 16);

  private final Stands stands = new Stands();
  private final Reach around = around();

  /** Everywhere to the west of a wall at 15. */
  private static Reach around() {
    var ground =
        BlockGrid.of(
                new GridBounds(new BlockPos(0, 0, 0), 32, 10, 32),
                (x, y, z) -> y == 0 || (x == 15 && y < 6) ? Block.SOLID : Block.AIR)
            .publish();
    var far = new BlockPos(20, 1, 16);
    var request = SearchRequest.of(new BlockPos(4, 1, 16).feet(), Goal.at(far));
    return new Flood(ground).from(ground, request);
  }

  /** Where a bot waits for somebody on the other side of the wall from {@code nearest}. */
  private BlockPos take(int bot, BlockPos nearest, long tick) {
    var beyond = nearest.offset(3, 0, 0).feet();
    return stands.take(new CombatantId(bot), beyond, around, tick).orElseThrow();
  }

  @Test
  void eachHasAPlaceOfItsOwnOnTheNearSide() {
    var taken = new ArrayList<BlockPos>();
    for (var bot = 0; bot < 5; bot++) {
      var cell = take(bot, NEAREST, 1);
      assertThat(around.contains(cell.x(), cell.y(), cell.z())).isTrue();
      assertThat(cell.feet().distance(NEAREST.feet())).isLessThan(9);
      assertThat(taken)
          .allSatisfy(
              other -> assertThat(other.feet().distance(cell.feet())).isGreaterThanOrEqualTo(3));
      taken.add(cell);
    }
    assertThat(taken).first().isEqualTo(NEAREST);
  }

  @Test
  void itKeepsItsPlaceUntilTheNearestIsSomewhereElse() {
    take(1, NEAREST, 1);
    var mine = take(2, NEAREST, 1);
    assertThat(take(2, NEAREST.offset(0, 0, 3), 50)).isEqualTo(mine);
    var moved = NEAREST.offset(0, 0, -14);
    assertThat(take(2, moved, 90)).isEqualTo(moved);
  }

  @Test
  void aPlaceNobodyAsksForIsFreeAgain() {
    take(1, NEAREST, 1);
    assertThat(take(2, NEAREST, 50)).isNotEqualTo(NEAREST);
    assertThat(take(3, NEAREST, 200)).isEqualTo(NEAREST);
  }

  @Test
  void whereItWaitedIsKnownForAMoment() {
    var cell = take(1, NEAREST, 1);
    assertThat(stands.lately(new CombatantId(1), 30)).contains(cell);
    assertThat(stands.lately(new CombatantId(1), 60)).isEmpty();
    assertThat(stands.lately(new CombatantId(2), 30)).isEmpty();
  }
}
