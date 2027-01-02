package com.shepherdjerred.thestorm.sndbots.domain.work;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** Blocks take as long to break as the Minecraft wiki says they do. */
final class BreakTimeTest {

  @ParameterizedTest
  @CsvSource(
      useHeadersInDisplayName = true,
      textBlock =
          """
          hardness, speed, fit,   ticks
          # Dirt and stone by hand
          0.5,      1,     true,  15
          1.5,      1,     false, 150
          # Stone with a wooden, an iron and a diamond pickaxe
          1.5,      2,     true,  23
          1.5,      6,     true,  8
          1.5,      8,     true,  6
          # Planks with a wooden axe
          2,        2,     true,  30
          # Grass
          0,        1,     true,  1
          """)
  void aBlockTakesItsTime(double hardness, double speed, boolean fit, int ticks) {
    assertThat(BreakTime.ticks(BreakTime.perTick(hardness, speed, fit))).isEqualTo(ticks);
  }

  @Test
  void bedrockNeverBreaks() {
    assertThat(BreakTime.ticks(BreakTime.perTick(-1, 8, true))).isEqualTo(BlockWork.UNBREAKABLE);
  }
}
