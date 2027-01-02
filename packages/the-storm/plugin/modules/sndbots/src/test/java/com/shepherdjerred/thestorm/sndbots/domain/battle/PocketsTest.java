package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import org.junit.jupiter.api.Test;

/** A field 64 wide with a room 5 wide on it. */
final class PocketsTest {
  private static final GridBounds BOUNDS = new GridBounds(new BlockPos(0, 0, 0), 64, 10, 64);
  private static final Vec3 INSIDE = new Vec3(32.5, 1, 32.5);
  private static final Vec3 OUTSIDE = new Vec3(10.5, 1, 32.5);

  private final BlockGrid ground =
      BlockGrid.of(
          BOUNDS,
          (x, y, z) -> {
            var wall = Math.max(Math.abs(x - 32), Math.abs(z - 32)) == 3 && y < 6;
            return y == 0 || wall ? Block.SOLID : Block.AIR;
          });
  private final Pockets pockets = new Pockets();

  private boolean holds(Vec3 feet, long tick) {
    return pockets.hold(feet, ground.publish(), tick);
  }

  @Test
  void onlyWhoeverIsShutInIsInOne() {
    assertThat(holds(INSIDE, 1)).isTrue();
    assertThat(holds(OUTSIDE, 1)).isFalse();
  }

  @Test
  void askingAgainCostsNothingWhileTheGroundIsTheSame() {
    holds(INSIDE, 1);
    holds(OUTSIDE, 1);
    var looked = pockets.looked();
    for (var tick = 2; tick < 90; tick++) {
      assertThat(holds(INSIDE.plus(1, 0, 1), tick)).isTrue();
      assertThat(holds(OUTSIDE, tick)).isFalse();
    }
    assertThat(pockets.looked()).isEqualTo(looked);
  }

  @Test
  void aHoleInTheWallLetsThemOut() {
    assertThat(holds(INSIDE, 1)).isTrue();
    for (var y = 1; y < 4; y++) ground.set(new BlockPos(29, y, 32), Block.AIR);
    assertThat(holds(INSIDE, 2)).isFalse();
  }

  @Test
  void onlyGroundNearOneThatHasChangedSinceMayBeAWayIn() {
    var before = ground.publish().revision();
    ground.set(new BlockPos(2, 1, 2), Block.SOLID);
    assertThat(holds(INSIDE, 1)).isTrue();
    assertThat(pockets.disturbed(INSIDE, ground.publish(), before)).isFalse();
    ground.set(new BlockPos(32, 5, 29), Block.AIR);
    assertThat(holds(INSIDE, 2)).isTrue();
    assertThat(pockets.disturbed(INSIDE, ground.publish(), before)).isTrue();
    assertThat(pockets.disturbed(INSIDE, ground.publish(), ground.publish().revision())).isFalse();
  }
}
