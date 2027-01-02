package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import org.junit.jupiter.api.Test;

final class MiresTest {
  private static final BlockPos STUCK = new BlockPos(3, 1, 4);

  @Test
  void wherePeopleGotNowhereCostsUnlessItIsWhereTheyAreGoing() {
    var mires = new Mires();
    mires.add(STUCK, 0);
    assertThat(mires.tolls(Goal.at(new BlockPos(9, 1, 9)), 1).ticks(3, 1, 4)).isPositive();
    assertThat(mires.tolls(Goal.at(STUCK), 1).ticks(3, 1, 4)).isZero();
  }
}
