package com.shepherdjerred.thestorm.core.counters;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;
import static org.assertj.core.api.Assertions.assertThatIllegalStateException;

import com.shepherdjerred.thestorm.core.counters.GameCounters.Cell;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.IntStream;
import org.bukkit.World;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockbukkit.mockbukkit.MockBukkit;

final class GameCountersTest {
  private static final GameCounter FLIGHTS = GameCounter.LAUNCH_TOWER_FLIGHTS;
  private static final Instant NOW = Instant.parse("2026-12-31T12:00:00Z");

  private final GameCounters counters = new GameCounters(() -> NOW);
  private World skylands;

  @BeforeEach
  void start() {
    skylands = MockBukkit.mock().addSimpleWorld("skylands");
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void addsUpUntilDrained() {
    counters.declare(FLIGHTS, List.of("h", "i1"));
    counters.add(FLIGHTS, "h", skylands);
    counters.add(FLIGHTS, "h", skylands);
    counters.add(FLIGHTS, "i1", skylands);

    var batch = counters.drain();
    assertThat(batch.started()).isEqualTo(Map.of(FLIGHTS, NOW));
    assertThat(batch.counts())
        .isEqualTo(
            Map.of(
                new Cell(FLIGHTS, "h", "skylands", NOW),
                2L,
                new Cell(FLIGHTS, "i1", "skylands", NOW),
                1L));
    assertThat(counters.drain().isEmpty()).isTrue();
  }

  @Test
  void aRestoredBatchJoinsLaterCounts() {
    counters.declare(FLIGHTS, List.of("h"));
    counters.add(FLIGHTS, "h", skylands);
    var failed = counters.drain();
    counters.add(FLIGHTS, "h", skylands);
    counters.restore(failed);

    var batch = counters.drain();
    assertThat(batch.started()).containsKey(FLIGHTS);
    assertThat(batch.counts())
        .containsExactly(Map.entry(new Cell(FLIGHTS, "h", "skylands", NOW), 2L));
  }

  @Test
  void countsEitherSideOfAnHourBoundaryStayApart() {
    var clock = new AtomicReference<>(Instant.parse("2026-12-31T12:59:59Z"));
    var hourly = new GameCounters(clock::get);
    hourly.declare(FLIGHTS, List.of("h"));
    hourly.add(FLIGHTS, "h", skylands);
    clock.set(Instant.parse("2026-12-31T13:00:00Z"));
    hourly.add(FLIGHTS, "h", skylands);

    assertThat(hourly.drain().counts())
        .containsOnly(
            Map.entry(new Cell(FLIGHTS, "h", "skylands", NOW), 1L),
            Map.entry(new Cell(FLIGHTS, "h", "skylands", NOW.plusSeconds(3600)), 1L));
  }

  @Test
  void aFailedSaveRetriedInTheNextHourKeepsItsHour() {
    var clock = new AtomicReference<>(Instant.parse("2026-12-31T12:59:00Z"));
    var hourly = new GameCounters(clock::get);
    hourly.declare(FLIGHTS, List.of("h"));
    hourly.add(FLIGHTS, "h", skylands);
    var failed = hourly.drain();
    clock.set(Instant.parse("2026-12-31T13:01:00Z"));
    hourly.restore(failed);

    assertThat(hourly.drain().counts())
        .containsExactly(Map.entry(new Cell(FLIGHTS, "h", "skylands", NOW), 1L));
  }

  @Test
  void undeclaredSubkeysAreCountedAsOther() {
    counters.declare(FLIGHTS, List.of("h"));
    counters.add(FLIGHTS, "alice", skylands);
    counters.add(FLIGHTS, "bob", skylands);
    assertThat(counters.drain().counts())
        .containsExactly(Map.entry(new Cell(FLIGHTS, GameCounters.OTHER, "skylands", NOW), 2L));
  }

  @Test
  void subkeysPastTheLimitAreCountedAsOther() {
    var many = IntStream.range(0, FLIGHTS.maxSubkeys() + 5).mapToObj(i -> "t" + i).toList();
    counters.declare(FLIGHTS, many);
    many.forEach(subkey -> counters.add(FLIGHTS, subkey, skylands));
    var counts = counters.drain().counts();
    assertThat(counts).hasSize(FLIGHTS.maxSubkeys() + 1);
    assertThat(counts).containsEntry(new Cell(FLIGHTS, GameCounters.OTHER, "skylands", NOW), 5L);
  }

  @Test
  void countingBeforeDeclaringIsAWiringBug() {
    assertThatIllegalStateException().isThrownBy(() -> counters.add(FLIGHTS, "h", skylands));
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "",
        "other",
        "Alice",
        "10",
        "10:64:-200",
        "world:10:64",
        "6f1c2a4e-1b2d-4c3e-8f4a-5b6c7d8e9f01",
        "af1c2a4e1b2d4c3e8f4a5b6c7d8e9f01",
        "gate:af1c2a4e-ab2d-ac3e-af4a-ab6c7d8e9f01",
        "abcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcde"
      })
  void refusesPlayerIdsCoordinatesAndOversizedSubkeys(String subkey) {
    assertThatIllegalArgumentException()
        .isThrownBy(() -> counters.declare(FLIGHTS, List.of(subkey)));
  }

  @ParameterizedTest
  @ValueSource(strings = {"h", "minecraft:cherry_grove", "g1a2b3c4d>g9f8e7d6c", "blocks/deepslate"})
  void acceptsContentIds(String subkey) {
    counters.declare(FLIGHTS, List.of(subkey));
    counters.add(FLIGHTS, subkey, skylands);
    assertThat(counters.drain().counts()).containsKey(new Cell(FLIGHTS, subkey, "skylands", NOW));
  }

  @Test
  void keysAreUniqueAndFitTheContract() {
    assertThat(Arrays.stream(GameCounter.values()).map(GameCounter::key))
        .doesNotHaveDuplicates()
        .allMatch(key -> key.matches("[a-z][a-z0-9_]{0,47}"));
  }
}
