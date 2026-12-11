package com.shepherdjerred.thestorm.skills.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.HashMap;
import java.util.Map;
import java.util.SplittableRandom;
import java.util.random.RandomGenerator;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

final class ScrollDrawTest {

  /** One spell per tier, named after it. */
  private static final Map<String, Integer> ONE_PER_TIER =
      Map.of("one", 1, "two", 2, "three", 3, "four", 4, "five", 5);

  /** Rolls 0, 1, 2, ... in turn, so a full cycle visits every slot of the draw once. */
  private static final class Counting implements RandomGenerator {
    private int next;

    @Override
    public long nextLong() {
      return next++;
    }

    @Override
    public int nextInt(int bound) {
      return next++ % bound;
    }
  }

  @Test
  void lowerTiersWeighMore() {
    assertThat(IntStream.rangeClosed(1, 5).map(ScrollDraw::weight)).containsExactly(5, 4, 3, 2, 1);
    assertThatThrownBy(() -> ScrollDraw.weight(0)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> ScrollDraw.weight(6)).isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void eachSpellIsDrawnInProportionToItsWeight() {
    var random = new Counting();
    var drawn = new HashMap<String, Integer>();
    // 15 = 5 + 4 + 3 + 2 + 1: one full cycle of the draw.
    for (var roll = 0; roll < 15; roll++) {
      drawn.merge(ScrollDraw.pick(ONE_PER_TIER, random).orElseThrow(), 1, Integer::sum);
    }

    assertThat(drawn)
        .containsExactlyInAnyOrderEntriesOf(
            Map.of("one", 5, "two", 4, "three", 3, "four", 2, "five", 1));
  }

  @Test
  void aSeededGeneratorDrawsTheSameSpellWhateverTheMapOrder() {
    var shuffled = new HashMap<>(ONE_PER_TIER);

    for (var seed = 0L; seed < 20; seed++) {
      assertThat(ScrollDraw.pick(shuffled, new SplittableRandom(seed)))
          .isPresent()
          .isEqualTo(ScrollDraw.pick(ONE_PER_TIER, new SplittableRandom(seed)));
    }
  }

  @Test
  void noSpellsDrawNothing() {
    assertThat(ScrollDraw.pick(Map.of(), new Counting())).isEmpty();
  }
}
