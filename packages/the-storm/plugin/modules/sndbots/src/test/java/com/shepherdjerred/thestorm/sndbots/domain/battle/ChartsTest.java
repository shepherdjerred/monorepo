package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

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
}
