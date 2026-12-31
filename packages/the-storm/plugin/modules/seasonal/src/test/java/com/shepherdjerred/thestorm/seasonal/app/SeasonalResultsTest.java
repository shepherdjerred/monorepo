package com.shepherdjerred.thestorm.seasonal.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.seasonal.adapter.db.JooqSeasonalStore;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead.ActivityMetrics;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead.Dates;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead.Edition;
import com.shepherdjerred.thestorm.seasonal.config.SeasonalYaml;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class SeasonalResultsTest {
  private static final UUID ALICE = UUID.fromString("00000000-0000-0000-0000-00000000000a");
  private static final UUID BOB = UUID.fromString("00000000-0000-0000-0000-00000000000b");
  private static final Instant T0 = Instant.parse("2026-12-24T18:00:00Z");
  private static final SeasonalConfig SHIPPED =
      SeasonalYaml.load(Path.of("../../../server/owned/plugins/TheStorm/seasonal.yml"));

  @TempDir Path directory;
  private StormDatabase database;
  private JooqSeasonalStore store;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("seasonal.db"));
    database.migrate("seasonal", SeasonalResultsTest.class.getClassLoader());
    store = new JooqSeasonalStore(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void anEndedEventKeepsItsResultsMilestonesAndPrizes() {
    find(ALICE, "present_1");
    find(ALICE, "present_2");
    find(BOB, "present_1");
    tally(new ActivityRef("winter_vigil", 2026, "light_the_vigil"), Map.of(ALICE, 300L));
    tally(new ActivityRef("deep_freeze", 2027, "coldwater_derby"), Map.of(ALICE, 4L, BOB, 9L));

    var results = results("2027-06-01T12:00:00Z");

    assertThat(results)
        .extracting(
            result -> result.meta().id(), result -> result.dates(), result -> result.edition())
        .containsExactly(
            tuple("deep_freeze", new Dates("2027-01-15", "2027-01-21"), new Edition(2027, true, 2)),
            tuple(
                "winter_vigil", new Dates("2026-12-24", "2027-01-01"), new Edition(2026, true, 2)));
    var derby =
        results.getFirst().activities().stream()
            .filter(result -> result.activity().meta().id().equals("coldwater_derby"))
            .findFirst()
            .orElseThrow();
    assertThat(derby.prizedPlaces()).isEqualTo(5);
    assertThat(derby.milestones()).isEmpty();
    assertThat(derby.activity().leaders())
        .extracting(standing -> standing.player(), standing -> standing.value())
        .containsExactly(tuple(BOB, 9L), tuple(ALICE, 4L));
    assertThat(results.getLast().activities())
        .extracting(
            result -> result.activity().meta().id(),
            result -> result.activity().metrics(),
            result -> result.milestones(),
            result -> result.prizedPlaces())
        .containsExactly(
            tuple("advent", new ActivityMetrics(0, 9, 0), List.of(), 0),
            tuple("presents", new ActivityMetrics(3, 15, 2), List.of(5L, 10L, 15L), 0),
            tuple(
                "light_the_vigil",
                new ActivityMetrics(300, 1500, 1),
                List.of(250L, 750L, 1500L),
                0));
  }

  @Test
  void earlierYearsRemovedEventsAndUnenteredContestsAreLeftOut() {
    tally(new ActivityRef("winter_vigil", 2025, "light_the_vigil"), Map.of(ALICE, 300L));
    tally(new ActivityRef("example_event", 2026, "light_the_vigil"), Map.of(ALICE, 300L));
    var derby =
        (Activity.Contest)
            SHIPPED.event("deep_freeze").orElseThrow().activities().stream()
                .filter(activity -> activity instanceof Activity.Contest)
                .findFirst()
                .orElseThrow();
    // The game settles a contest even when nobody entered.
    store.settleContest(new ActivityRef("deep_freeze", 2026, derby.id()), derby, T0).join();

    assertThat(results("2027-06-01T12:00:00Z")).isEmpty();
  }

  @Test
  void aResultIsCompleteOnceTheLastDayIsSaved() {
    find(ALICE, "present_1");

    // Winter Vigil's last day, January 1, ends at 08:00 UTC on January 2.
    assertThat(complete("2026-12-31T20:00:00Z")).isFalse();
    assertThat(complete("2027-01-02T08:09:59Z")).isFalse();
    assertThat(complete("2027-01-02T08:10:00Z")).isTrue();
  }

  @Test
  void aResetPlayerLeavesTheResults() {
    find(ALICE, "present_1");
    find(BOB, "present_1");
    store.reset(ALICE).join();

    var result = results("2026-12-31T20:00:00Z").getFirst();
    assertThat(result.edition().participants()).isEqualTo(1);
    assertThat(result.activities().get(1).activity().leaders())
        .extracting(standing -> standing.player())
        .containsExactly(BOB);
  }

  @Test
  void theCalendarHasEveryEventWithItsRunningOrNextDates() {
    var calendar = at("2026-12-31T20:00:00Z").calendar();

    assertThat(calendar).hasSameSizeAs(SHIPPED.events());
    assertThat(calendar)
        .extracting(event -> event.meta().id(), event -> event.dates())
        .contains(
            tuple("winter_vigil", new Dates("2026-12-24", "2027-01-01")),
            tuple("deep_freeze", new Dates("2027-01-15", "2027-01-21")),
            tuple("stormnight", new Dates("2027-10-25", "2027-10-31")));
    assertThat(calendar)
        .filteredOn(event -> event.meta().id().equals("winter_vigil"))
        .flatExtracting(event -> event.activities())
        .extracting(activity -> activity.kind())
        .containsExactly("doors", "hunt", "goal", "quests", "shop", "npc");
  }

  private boolean complete(String now) {
    return results(now).getFirst().edition().complete();
  }

  private List<SeasonalStatsRead.Result> results(String now) {
    return at(now).results().join();
  }

  private SeasonalResults at(String now) {
    return new SeasonalResults(SHIPPED, store, InstantSource.fixed(Instant.parse(now)));
  }

  private void find(UUID player, String item) {
    var ref = new ActivityRef("winter_vigil", 2026, "presents");
    store.find(new SeasonalStore.HuntVisit(ref, player, item, List.of(), T0, 0, "Example")).join();
  }

  private void tally(ActivityRef ref, Map<UUID, Long> amounts) {
    store.tally(List.of(new SeasonalStore.TallyBatch(ref, amounts, Optional.empty())), T0).join();
  }
}
