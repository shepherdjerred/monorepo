package com.shepherdjerred.thestorm.core.metrics;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import org.junit.jupiter.api.Test;

/** Counters register once by name and count per label tuple. */
final class GameMetricsTest {

  @Test
  void registeringTheSameCounterTwiceSharesItsSeries() {
    var metrics = new GameMetrics();
    var first = metrics.counter("thestorm_kicks_total", "Kicks.", List.of("cause"));
    var second = metrics.counter("thestorm_kicks_total", "Kicks.", List.of("cause"));
    first.increment("timeout");
    second.add(2, "timeout");
    second.increment("spam");

    assertThat(metrics.counters()).containsExactly(first);
    assertThat(first.values())
        .containsEntry(List.of("timeout"), 3L)
        .containsEntry(List.of("spam"), 1L);
  }

  @Test
  void wiringMistakesThrow() {
    var metrics = new GameMetrics();
    metrics.counter("thestorm_kicks_total", "Kicks.", List.of("cause"));

    assertThatThrownBy(() -> metrics.counter("kicks", "Kicks.", List.of()))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> metrics.counter("thestorm_kicks_total", "Kicks.", List.of()))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(() -> metrics.counter("thestorm_x_total", "X.", List.of("le")))
        .isInstanceOf(IllegalArgumentException.class);
    var kicks = metrics.counter("thestorm_kicks_total", "Kicks.", List.of("cause"));
    assertThatThrownBy(kicks::increment).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> kicks.add(-1, "spam")).isInstanceOf(IllegalArgumentException.class);
  }
}
