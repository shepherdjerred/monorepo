package com.shepherdjerred.thestorm.mobs.domain.level;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.mobs.domain.config.MobsConfig;
import com.shepherdjerred.thestorm.mobs.testing.FixedRandom;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** How hard Skylands gets with distance, from the mobs.yml the server ships. */
final class SkylandsLevelsTest {

  /** How far out the world goes. */
  private static final int EDGE = 2_900;

  private static final int NOON = 6_000;
  private static final int MIDNIGHT = 18_000;
  private static final int FULL_MOON = 0;
  private static final int NEW_MOON = 4;

  private final MobsConfig config =
      ConfigFiles.load(
          Path.of("../../../server/owned/plugins/TheStorm/mobs.yml"), MobsConfig.class);
  private final LevelCalculator calculator =
      new LevelCalculator(config.levels(), config.progression());

  private Levelled level(SpawnSite site, FixedRandom random) {
    return calculator.level(site, random).orElseThrow();
  }

  private static SpawnSite quiet(int distance, int y) {
    return new SpawnSite("skylands", distance, y, NEW_MOON, NOON);
  }

  @ParameterizedTest(name = "{0} blocks out: level {1}-{2}")
  @CsvSource({
    "0, 1, 1",
    "100, 1, 2",
    "250, 2, 6",
    "500, 5, 12",
    "1000, 12, 26",
    "1500, 26, 48",
    "2000, 48, 66",
    "2500, 66, 84",
    "2900, 84, 100",
  })
  void levelsClimbWithDistance(int distance, int lowest, int highest) {
    assertThat(level(quiet(distance, 120), FixedRandom.lowest()).level()).isEqualTo(lowest);
    assertThat(level(quiet(distance, 120), FixedRandom.highest()).level()).isEqualTo(highest);
  }

  @Test
  void depthNeverRaisesLevels() {
    for (var distance = 0; distance <= EDGE; distance += 100) {
      for (var y : new int[] {-64, 0, 61, 200}) {
        assertThat(level(quiet(distance, y), FixedRandom.highest()).depthBonus()).isZero();
      }
    }
  }

  @Test
  void nothingSpawnsAboveLevelOneHundred() {
    // The corners of a square world lie further out than its edge.
    for (var distance = 0; distance <= 2 * EDGE; distance += 50) {
      var fullMoon = new SpawnSite("skylands", distance, 120, FULL_MOON, MIDNIGHT);
      assertThat(level(fullMoon, FixedRandom.highest()).level()).isLessThanOrEqualTo(100);
    }
    assertThat(calculator.cap()).isEqualTo(100);
  }
}
