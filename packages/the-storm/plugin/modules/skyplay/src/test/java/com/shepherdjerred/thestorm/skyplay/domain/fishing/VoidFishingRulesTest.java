package com.shepherdjerred.thestorm.skyplay.domain.fishing;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayConfig;
import com.shepherdjerred.thestorm.skyplay.domain.fishing.FishingConfig.Bite;
import com.shepherdjerred.thestorm.skyplay.domain.fishing.FishingConfig.Catch;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Random;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class VoidFishingRulesTest {

  private static final Path SHIPPED =
      Path.of("../../../server/owned/plugins/TheStorm/skyplay.json");
  private static final Bite BITE =
      new Bite(
          Duration.ofSeconds(5),
          Duration.ofSeconds(25),
          Duration.ofSeconds(5),
          Duration.ofMillis(1500));

  @TempDir Path directory;

  private static int ticksUntil(Line line, Line.Change wanted) {
    for (var ticks = 1; ticks < 10_000; ticks++) {
      var change = line.tick();
      if (change == wanted) {
        return ticks;
      }
      assertThat(change).isEqualTo(Line.Change.NONE);
    }
    throw new AssertionError("never " + wanted);
  }

  @ParameterizedTest
  @CsvSource({"0, 1.0, 100, 500", "3, 1.0, 100, 200", "9, 1.0, 100, 100", "0, 0.5, 50, 250"})
  void lureAndSkillShortenTheWait(int lure, double share, int least, int most) {
    var random = new Random(1);
    var waits =
        IntStream.range(0, 2000)
            .map(_ ->
                ticksUntil(new Line(BITE, new Line.Help(lure, share), random), Line.Change.BITE))
            .summaryStatistics();

    assertThat(waits.getMin()).isBetween(least, least + 5);
    assertThat(waits.getMax()).isBetween(most - 5, most);
  }

  @Test
  void aBiteGetsAwayAndAnotherComes() {
    var line = new Line(BITE, new Line.Help(0, 1), new Random(1));
    for (var round = 0; round < 3; round++) {
      assertThat(line.biting()).isFalse();
      var _ = ticksUntil(line, Line.Change.BITE);
      assertThat(line.biting()).isTrue();
      assertThat(ticksUntil(line, Line.Change.GOT_AWAY)).isEqualTo(30);
    }
  }

  private static long treasures(CatchTable table, int luck) {
    var random = new Random(7);
    return IntStream.range(0, 50_000).filter(_ -> table.draw(luck, random).treasure()).count();
  }

  @Test
  void catchesComeUpByWeightAndLuckFavoursTreasure() {
    var table =
        new CatchTable(
            new FishingConfig(
                6,
                BITE,
                0.5,
                List.of(
                    new Catch("CLOUD_MINNOW", 90, 1, false), new Catch("SKYGLASS", 10, 1, true))));

    assertThat(treasures(table, 0)).isBetween(4700L, 5300L);
    // Two levels double the ten: 20 of 110.
    assertThat(treasures(table, 2)).isBetween(8800L, 9400L);
  }

  @Test
  void amountsRunFromOneToTheMost() {
    var random = new Random(3);
    var amounts =
        IntStream.range(0, 500)
            .map(_ -> CatchTable.amount(new Catch("SKYGLASS", 1, 3, false), random))
            .distinct()
            .sorted()
            .boxed()
            .toList();

    assertThat(amounts).containsExactly(1, 2, 3);
  }

  @Test
  void theShippedVoidHoldsEverythingTheDesignPromises() {
    var fishing = ConfigFiles.load(SHIPPED, SkyplayConfig.class).fishing();

    assertThat(fishing.catches())
        .extracting(Catch::item)
        .contains("SKYGLASS", "BOTTLED_GUST")
        .contains(
            java.util.Arrays.stream(SkyFish.values()).map(SkyFish::name).toArray(String[]::new));
    assertThat(fishing.catches()).anyMatch(Catch::treasure);
  }

  @Test
  void brokenNumbersStopTheServer() throws Exception {
    var text = Files.readString(SHIPPED);
    assertThat(text).contains("\"least\": \"PT5S\"");
    var file =
        Files.writeString(
            directory.resolve("skyplay.json"),
            text.replace("\"least\": \"PT5S\"", "\"least\": \"PT50S\""));

    assertThatThrownBy(() -> ConfigFiles.load(file, SkyplayConfig.class))
        .isInstanceOf(IllegalStateException.class);
    var fish = new Catch("GALEFIN", 1, 1, false);
    assertThatIllegalArgumentException()
        .isThrownBy(() -> new FishingConfig(6, BITE, 0, List.of(fish, fish)));
    assertThatIllegalArgumentException()
        .isThrownBy(() -> new FishingConfig(32, BITE, 0, List.of(fish)));
  }
}
