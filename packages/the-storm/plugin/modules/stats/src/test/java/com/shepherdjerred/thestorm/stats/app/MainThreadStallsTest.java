package com.shepherdjerred.thestorm.stats.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Each freeze of the main thread counts once, and lag does not count. */
final class MainThreadStallsTest {

  private final GameMetrics metrics = new GameMetrics();
  private long now = -10;
  private final MainThreadStalls stalls = new MainThreadStalls(metrics, () -> now);

  @Test
  void theCounterStartsAtZero() {
    assertThat(count()).isZero();
  }

  @Test
  void slowStartupAndLagAreNotFreezes() {
    now += Duration.ofMinutes(2).toNanos();
    stalls.beat();
    now += Duration.ofSeconds(4).toNanos();
    stalls.beat();

    assertThat(count()).isZero();
  }

  @Test
  void aFreezeCountsOnceHoweverLongItLasts() {
    stalls.beat();
    now += Duration.ofSeconds(27).toNanos();
    stalls.beat();
    now += Duration.ofSeconds(1).toNanos();
    stalls.beat();

    assertThat(count()).isEqualTo(1);
  }

  private long count() {
    return metrics.counters().getFirst().values().getOrDefault(List.of(), -1L);
  }
}
