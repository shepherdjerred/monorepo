package com.shepherdjerred.thestorm.stats.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.RecordedNames;
import com.shepherdjerred.thestorm.core.players.RecordedNames.RecordedName;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

final class NameFallbacksTest {

  private static final Instant EARLIER = Instant.parse("2026-10-01T00:00:00Z");
  private static final Instant LATER = Instant.parse("2026-11-01T00:00:00Z");
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final UUID CAROL = new UUID(0, 3);

  private static RecordedNames source(RecordedName... names) {
    return () -> CompletableFuture.completedFuture(Arrays.asList(names));
  }

  private static Map<UUID, String> fill(Map<UUID, String> own, RecordedNames... sources) {
    return new NameFallbacks(List.of(sources), LoggerFactory.getLogger(NameFallbacksTest.class))
        .fill(own)
        .join();
  }

  @Test
  void theNewestDatedNameWinsAndBeatsUndatedOnes() {
    var names =
        fill(
            Map.of(),
            source(new RecordedName(ALICE, "Roster", null)),
            source(new RecordedName(ALICE, "Newer", LATER)),
            source(new RecordedName(ALICE, "Older", EARLIER)));

    assertThat(names).containsExactly(Map.entry(ALICE, "Newer"));
  }

  @Test
  void undatedNamesRankInSourceOrderAndBlanksAreSkipped() {
    var names =
        fill(
            Map.of(),
            source(new RecordedName(BOB, "", null)),
            source(new RecordedName(BOB, "Live", null)),
            source(new RecordedName(BOB, "Archive", null)));

    assertThat(names).containsExactly(Map.entry(BOB, "Live"));
  }

  @Test
  void aStatsNameAlwaysWinsAndAFailedSourceIsSkipped() {
    var names =
        fill(
            Map.of(ALICE, "Alice"),
            () -> CompletableFuture.failedFuture(new IllegalStateException("closed")),
            source(
                new RecordedName(ALICE, "Other", LATER), new RecordedName(CAROL, "Carol", null)));

    assertThat(names).containsOnly(Map.entry(ALICE, "Alice"), Map.entry(CAROL, "Carol"));
  }
}
