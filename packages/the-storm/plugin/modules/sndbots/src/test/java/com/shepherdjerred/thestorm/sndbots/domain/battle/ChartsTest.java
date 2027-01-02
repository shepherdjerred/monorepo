package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.Goal;
import com.shepherdjerred.thestorm.sndbots.domain.live.Reach;
import com.shepherdjerred.thestorm.sndbots.domain.live.SearchRequest;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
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

  @Test
  void workersOnTwoTicksAtOnceShareTheNewerOnes() {
    assertThat(granted(5, 10, 5, 10, 5, 10, 5, 10)).isEqualTo(1 + Charts.LARGE_SEARCHES);
  }

  /** Two banks of 128 by 62 blocks with a gap between them that is too wide to leap. */
  private static BlockGrid banks() {
    return BlockGrid.of(
        new GridBounds(new BlockPos(0, 0, 0), 128, 16, 128),
        (x, y, z) -> y < 3 && (z < 62 || z > 65) ? Block.SOLID : Block.AIR);
  }

  private Optional<Reach> ask(BlockGrid ground, Vec3 from, BlockPos to, long tick) {
    return charts.reach(ground.publish(), SearchRequest.of(from, Goal.at(to)), tick);
  }

  @Test
  void oneLookAtWhatIsCutOffServesEverybodyThere() {
    var ground = banks();
    var over = new BlockPos(5, 3, 100);
    assertThat(ask(ground, new Vec3(5.5, 3, 5.5), over, 1)).isPresent();
    var looked = charts.positions();
    assertThat(looked).isEqualTo(128 * 62);
    for (var x = 10; x < 30; x++)
      assertThat(ask(ground, new Vec3(x + 0.5, 3, 40.5), over, 1)).isPresent();
    assertThat(charts.positions()).isEqualTo(looked);
  }

  @Test
  void whoAsksSomethingElseWaitsUntilThatIsMadeUpFor() {
    var ground = banks();
    ask(ground, new Vec3(5.5, 3, 5.5), new BlockPos(5, 3, 100), 1);
    var from = new Vec3(5.5, 3, 100.5);
    var tick = 2L;
    while (ask(ground, from, new BlockPos(5, 3, 5), tick).isEmpty()) tick++;
    assertThat(tick).isEqualTo(1 + 128 * 62 / Charts.FLOODED_CELLS);
  }

  @Test
  void aBridgeMakesThemLookAgain() {
    var ground = banks();
    var from = new Vec3(5.5, 3, 5.5);
    var over = new BlockPos(5, 3, 100);
    assertThat(ask(ground, from, over, 1).orElseThrow().met()).isFalse();
    for (var z = 62; z <= 65; z++) ground.set(new BlockPos(60, 2, z), Block.SOLID);
    assertThat(ask(ground, from, over, 100).orElseThrow().met()).isTrue();
  }

  private static void crater(BlockGrid ground, BlockPos middle) {
    for (var x = -5; x <= 5; x++)
      for (var z = -5; z <= 5; z++)
        for (var y = -2; y <= 0; y++)
          if (x * x + 4 * y * y + z * z <= 25) ground.set(middle.offset(x, y, z), Block.AIR);
  }

  /** With a crater every five seconds the same answer has to do, or nobody would ever dig. */
  @Test
  void shellingElsewhereDoesNotMakeThemLookAtEverythingAgain() {
    var ground = banks();
    var from = new Vec3(5.5, 3, 5.5);
    var over = new BlockPos(5, 3, 100);
    ask(ground, from, over, 1);
    var looked = charts.positions();
    for (var shell = 1; shell <= 16; shell++) {
      var middle = new BlockPos(20 + 6 * shell, 2, 15 + 2 * shell);
      crater(ground, middle);
      var answer = ask(ground, from, over, 1);
      assertThat(answer).as("shell %d", shell).isPresent();
      assertThat(answer.orElseThrow().met()).isFalse();
    }
    assertThat(charts.positions() - looked).isLessThan(16 * 200);
  }
}
