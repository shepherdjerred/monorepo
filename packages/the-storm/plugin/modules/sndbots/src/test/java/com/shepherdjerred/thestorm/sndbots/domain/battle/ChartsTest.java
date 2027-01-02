package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.Boxes;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.map.RandomWorlds;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/** How many large searches a battle's bots may make between them. */
final class ChartsTest {
  private final Charts charts = new Charts(Optional.empty(), bot -> true);

  private int granted(long... ticks) {
    var granted = 0;
    for (var tick : ticks) if (charts.large(tick)) granted++;
    return granted;
  }

  @Test
  void eachTickHasItsOwnAllowance() {
    assertThat(granted(5, 5, 5, 5, 5)).isEqualTo(Charts.LARGE_SEARCHES);
    assertThat(granted(10, 10, 10, 10)).isEqualTo(Charts.LARGE_SEARCHES);
  }

  /** A cellar with a hole in its roof too high to get out by, made before any bot has thought. */
  @Test
  void aWayInMadeSinceTheSurveyIsKnownFromTheFirstThoughtOn() {
    var ground =
        BlockGrid.of(
            new GridBounds(new BlockPos(0, 0, 0), 48, 16, 48),
            (x, y, z) -> {
              var room = Math.max(Math.abs(x - 24), Math.abs(z - 24)) < 3 && y > 0 && y < 6;
              return y < 8 && !room ? Block.SOLID : Block.AIR;
            });
    var survey = ground.publish();
    var chart = new Surveyed.Chart(RandomWorlds.graph(survey), survey.revision());
    var outside = new Vec3(5.5, 8, 5.5);
    var inside = new Vec3(24.5, 1, 24.5);
    var untouched = new Charts(Optional.of(chart), bot -> true);
    assertThat(untouched.shut(outside, inside, survey, 1)).isTrue();

    Boxes.fill(ground, new BlockPos(24, 6, 24), new BlockPos(24, 7, 24), Block.AIR);
    var opened = new Charts(Optional.of(chart), bot -> true);
    assertThat(opened.pocketed(inside, ground.publish(), 1)).as("nobody gets out").isTrue();
    assertThat(opened.shut(outside, inside, ground.publish(), 1)).isFalse();
  }

  @Test
  void workersOnTwoTicksAtOnceShareTheNewerOnes() {
    assertThat(granted(5, 10, 5, 10, 5, 10, 5, 10)).isEqualTo(1 + Charts.LARGE_SEARCHES);
  }
}
