package com.shepherdjerred.thestorm.safety.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.safety.ContentSubmission;
import com.shepherdjerred.thestorm.safety.app.EvidenceQuery;
import com.shepherdjerred.thestorm.safety.domain.EvidenceBefore;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.UUID;
import java.util.random.RandomGeneratorFactory;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

final class EvidenceQueriesTest {
  @TempDir Path directory;
  private static final Instant NOW = Instant.parse("2026-10-16T13:00:00Z");
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final UUID PLAYER = new UUID(1, 2);

  private StormDatabase open(Path file) {
    var database = StormDatabase.open(file);
    database.migrate("safety", getClass().getClassLoader());
    return database;
  }

  private static ContentSubmission submission(int index) {
    return new ContentSubmission(
        new UUID(2, index),
        PLAYER,
        "Alice",
        "message",
        "dm:private",
        "private body " + index,
        "{components}",
        "recipient");
  }

  @Test
  void resetCapturesDeletedEventHighWaterIndependentlyOfItsTimestamp() {
    try (var database = open(directory.resolve("reset-sequence.db"))) {
      var store = new JooqEvidenceStore(database);
      store
          .observations(
              java.util.List.of(
                  new com.shepherdjerred.thestorm.safety.app.EvidenceStore.Observation(
                      submission(1), "observed", NOW.plusSeconds(60))))
          .join();
      store.reset(PLAYER, NOW).join();
      store
          .observations(
              java.util.List.of(
                  new com.shepherdjerred.thestorm.safety.app.EvidenceStore.Observation(
                      submission(2), "observed", NOW.minusSeconds(60))))
          .join();
      var values =
          database
              .read(dsl ->
                  dsl.fetch(
                          "SELECT source_sequence, (SELECT MAX(sequence) FROM safety_event) AS latest FROM safety_stats_reset")
                      .getFirst())
              .join();
      assertThat(values.get("source_sequence", Long.class)).isEqualTo(1L);
      assertThat(values.get("latest", Long.class)).isEqualTo(2L);
    }
  }

  @Test
  void activityBatchPersistsEverySnapshotAndReceiptAtomically() {
    try (var database = open(directory.resolve("batch.db"))) {
      var store = new JooqEvidenceStore(database);
      var batch =
          java.util.stream.IntStream.rangeClosed(1, 3)
              .mapToObj(index ->
                  new com.shepherdjerred.thestorm.safety.app.EvidenceStore.Observation(
                      submission(index), index == 2 ? "denied" : "observed", NOW.plusMillis(index)))
              .toList();
      store.observations(batch).join();
      assertThat(
              database
                  .read(dsl -> dsl.fetchCount(org.jooq.impl.DSL.table("safety_submission")))
                  .join())
          .isEqualTo(3);
      assertThat(
              database.read(dsl -> dsl.fetchCount(org.jooq.impl.DSL.table("safety_event"))).join())
          .isEqualTo(3);
      assertThat(store.strikes(PLAYER, "observed", NOW).join()).isEqualTo(2);
      assertThat(store.strikes(PLAYER, "denied", NOW).join()).isEqualTo(1);
      var rollback =
          java.util.List.of(
              new com.shepherdjerred.thestorm.safety.app.EvidenceStore.Observation(
                  submission(4), "observed", NOW),
              batch.getFirst());
      assertThatThrownBy(() -> store.observations(rollback).join())
          .isInstanceOf(java.util.concurrent.CompletionException.class);
      assertThat(
              database
                  .read(dsl -> dsl.fetchCount(org.jooq.impl.DSL.table("safety_submission")))
                  .join())
          .isEqualTo(3);
      assertThat(
              database.read(dsl -> dsl.fetchCount(org.jooq.impl.DSL.table("safety_event"))).join())
          .isEqualTo(3);
    }
  }

  private static String request(String action, long after, String until) {
    return JSON.writeValueAsString(
        new EvidenceQuery(
            action,
            "Alice",
            "private body",
            "message",
            "1970-01-01T00:00:00Z",
            until,
            after,
            2,
            ""));
  }

  private static EvidenceQueries queries(StormDatabase database) {
    return new EvidenceQueries(
        database,
        new JooqEvidenceStore(database),
        InstantSource.fixed(NOW),
        RandomGeneratorFactory.of("L64X128MixRandom").create(1));
  }

  @Test
  void overturnsRemainVisibleButStopCountingTowardEscalation() {
    try (var database = open(directory.resolve("evidence.db"))) {
      var store = new JooqEvidenceStore(database);
      var request = submission(1);
      store.attempt(request, NOW).join();
      store.event(request.id(), "penalty", "spam", NOW).join();
      store.event(request.id(), "advertising-warned", "", NOW).join();
      assertThat(store.strikes(PLAYER, "penalty", NOW.minusSeconds(1)).join()).isEqualTo(1);
      store.event(request.id(), "overturned", "Reviewer", NOW.plusMillis(1)).join();
      assertThat(store.strikes(PLAYER, "penalty", NOW.minusSeconds(1)).join()).isZero();
      assertThat(store.advertisingWarnings(PLAYER, NOW.minusSeconds(1), NOW.plusSeconds(1)).join())
          .isZero();
      var page =
          queries(database).query(request("search", 0, NOW.plusSeconds(1).toString()), "operator");
      assertThat(page.join()).contains("overturned", "penalty", "advertising-warned");
    }
  }

  @Test
  void pagesIncludeEventsAndExcludeNewerSubmissionsAndAccessAudit() {
    try (var database = open(directory.resolve("evidence.db"))) {
      var store = new JooqEvidenceStore(database);
      for (var index = 1; index <= 4; index++) {
        var submission = submission(index);
        store.attempt(submission, NOW.plusMillis(index)).join();
        store.event(submission.id(), "delivered", "", NOW.plusMillis(index)).join();
      }
      var access = queries(database);
      var until = NOW.plusMillis(3).toString();
      var first = JSON.readTree(access.query(request("export", 0, until), "operator").join());
      assertThat(first.required("rows").size()).isEqualTo(2);
      assertThat(first.required("events").size()).isEqualTo(2);
      assertThat(first.required("hasMore").asBoolean()).isTrue();
      var second =
          JSON.readTree(
              access
                  .query(request("export", first.required("next").asLong(), until), "operator")
                  .join());
      assertThat(second.required("rows").size()).isEqualTo(1);
      assertThat(second.required("hasMore").asBoolean()).isFalse();
      assertThat(second.toString())
          .contains("private body 3")
          .doesNotContain("private body 4", "evidence-access");
      assertThat(store.search("operator", "", 100).join()).contains("evidence-access");
    }
  }

  @Test
  void malformedQueriesDoNotExposePrivateInputInDiagnostics() {
    try (var database = open(directory.resolve("evidence.db"))) {
      var access = queries(database);
      assertThatThrownBy(() -> access.query("{\"private-body\":\"sensitive\"}", "operator"))
          .hasMessage("Invalid evidence query")
          .hasNoCause();
    }
  }

  @Test
  void warningsOnlyCountWhenTheyPrecedeTheNewAttempt() {
    try (var database = open(directory.resolve("evidence.db"))) {
      var store = new JooqEvidenceStore(database);
      store.attempt(submission(1), NOW).join();
      store.event(submission(1).id(), "advertising-warned", "", NOW.plusSeconds(2)).join();
      assertThat(store.advertisingWarnings(PLAYER, NOW, NOW.plusSeconds(1)).join()).isZero();
      assertThat(store.advertisingWarnings(PLAYER, NOW, NOW.plusSeconds(3)).join()).isEqualTo(1);
    }
  }

  @Test
  void evidenceSurvivesAStoppedDatabaseCopyAndRecoveryIsIdempotent() throws java.io.IOException {
    var file = directory.resolve("evidence.db");
    try (var database = open(file)) {
      var store = new JooqEvidenceStore(database);
      store.attempt(submission(1), NOW).join();
      store.event(submission(1).id(), "decision", "allowed", NOW).join();
      store.attempt(submission(2), NOW).join();
      store.event(submission(2).id(), "delivered", "", NOW).join();
    }
    var restored = Files.copy(file, directory.resolve("restored.db"));
    try (var database = open(restored)) {
      var store = new JooqEvidenceStore(database);
      assertThat(store.recover(NOW).join()).isEqualTo(1);
      assertThat(store.recover(NOW).join()).isZero();
      var page = queries(database).query(request("search", 0, NOW.toString()), "operator").join();
      assertThat(page).contains("private body 1", "private body 2", "interrupted", "delivered");
    }
  }

  private static ContentSubmission by(UUID player, int index) {
    return new ContentSubmission(
        new UUID(3, index), player, "Alice", "chat", "global", "line " + index, "", "");
  }

  private static java.util.List<String> lines(String rows) {
    return java.util.regex.Pattern.compile("line \\d+")
        .matcher(rows)
        .results()
        .map(java.util.regex.MatchResult::group)
        .toList();
  }

  @Test
  void datedPagesNeitherSkipNorRepeatRecordsThatShareATime() {
    try (var database = open(directory.resolve("evidence.db"))) {
      var store = new JooqEvidenceStore(database);
      var other = new UUID(9, 9);
      var expected = new java.util.ArrayList<String>();
      // Five records at one time, across page edges, with older and newer ones around them.
      for (var index = 1; index <= 9; index++) {
        var at = index <= 2 ? NOW.minusSeconds(60) : index <= 7 ? NOW : NOW.plusSeconds(60);
        store.attempt(by(PLAYER, index), at).join();
        store.attempt(by(other, index + 100), at).join();
        expected.addFirst("line " + index);
      }
      for (var limit = 1; limit <= 9; limit++) {
        var seen = new java.util.ArrayList<String>();
        var next = java.util.Optional.of(new EvidenceBefore(NOW.plusSeconds(61), 0));
        while (next.isPresent()) {
          var page = store.searchBefore(PLAYER, next.orElseThrow(), "", limit).join();
          assertThat(lines(page.rows())).hasSizeBetween(1, limit);
          seen.addAll(lines(page.rows()));
          next = page.older();
        }
        assertThat(seen).as("pages of %d", limit).isEqualTo(expected);
      }
    }
  }

  @Test
  void aDatedSearchExcludesItsOwnTimeAndFiltersByText() {
    try (var database = open(directory.resolve("evidence.db"))) {
      var store = new JooqEvidenceStore(database);
      store.attempt(by(PLAYER, 1), NOW.minusNanos(1)).join();
      store.attempt(by(PLAYER, 2), NOW).join();
      var before = new EvidenceBefore(NOW, 0);
      var page = store.searchBefore(PLAYER, before, "LINE", 20).join();
      assertThat(lines(page.rows())).containsExactly("line 1");
      assertThat(page.older()).isEmpty();
      assertThat(lines(store.searchBefore(PLAYER, before, "missing", 20).join().rows())).isEmpty();
    }
  }

  @Test
  void aDatedSearchUsesThePlayersIndexAndTheSameColumns() {
    try (var database = open(directory.resolve("evidence.db"))) {
      var store = new JooqEvidenceStore(database);
      store.attempt(by(PLAYER, 1), NOW).join();
      var dated =
          store.searchBefore(PLAYER, new EvidenceBefore(NOW.plusSeconds(1), 0), "", 20).join();
      assertThat(JSON.readTree(dated.rows()).required("records"))
          .isEqualTo(JSON.readTree(store.search("Alice", "", 20).join()).required("records"));
      var plan =
          database
              .read(dsl -> {
                var query =
                    JooqEvidenceStore.datedQuery(PLAYER, new EvidenceBefore(NOW, 5), "word", 21);
                return dsl.fetch(
                        "EXPLAIN QUERY PLAN " + dsl.render(query),
                        dsl.extractBindValues(query).toArray())
                    .getValues("detail", String.class);
              })
              .join();
      assertThat(plan).singleElement().asString().contains("USING INDEX safety_player_time");
    }
  }
}
