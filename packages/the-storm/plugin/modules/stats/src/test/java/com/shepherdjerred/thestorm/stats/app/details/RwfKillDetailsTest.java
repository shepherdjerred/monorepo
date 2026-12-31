package com.shepherdjerred.thestorm.stats.app.details;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.snd.adapter.db.JooqSndAnalyticsRead;
import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

final class RwfKillDetailsTest {
  private static final String ALICE = new UUID(0x4000L, 1).toString();
  private static final String BOB = new UUID(0x4000L, 2).toString();
  private static final String BOT = new UUID(0x2000L, 3).toString();
  private static final String FIRST = new UUID(0x4000L, 10).toString();
  private static final String SECOND = new UUID(0x4000L, 11).toString();

  @TempDir Path directory;
  private StormDatabase database;

  private record Fight(
      String kind, @Nullable String actor, @Nullable String target, @Nullable String kit) {}

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("rwf.db"));
    database.migrate("rwf", JooqSndAnalyticsRead.class.getClassLoader());
    for (var match : List.of(FIRST, SECOND)) {
      database
          .write(dsl ->
              dsl.execute(
                  "INSERT INTO snd_match (id, map, started_at, ended_at, humans, bots, recording_bytes, dropped_frames) VALUES (?, 'example', 1, 2, 2, 1, 0, 0)",
                  match))
          .join();
    }
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void deathsFrom2026AreSentWithBotsUnnamedAndNobodyKeptApart() {
    log(FIRST, 0, "2026-01-01T07:59:59.999Z", new Fight("kill", ALICE, BOB, "longbow"));
    log(FIRST, 1, "2026-02-01T00:00:01Z", new Fight("arm", null, "A", null));
    log(FIRST, 2, "2026-02-01T00:00:02Z", new Fight("kill", ALICE, BOB, "longbow"));
    log(FIRST, 3, "2026-02-01T00:00:03Z", new Fight("defuse", BOB, null, null));
    log(FIRST, 4, "2026-02-01T00:00:04Z", new Fight("kill", BOT, ALICE, "trooper"));
    log(SECOND, 0, "2026-01-01T08:00:00Z", new Fight("kill", null, BOT, null));

    var alice = new DetailsWire.RwfFighter(ALICE);
    var bot = new DetailsWire.RwfFighter(null);
    assertThat(sent(true))
        .containsExactly(
            new DetailsWire.RwfKill(
                new DetailsWire.RwfKillEntry(FIRST, 2, "2026-02-01T00:00:02Z"),
                new DetailsWire.RwfDeath(
                    alice, new DetailsWire.RwfFighter(BOB), "longbow", "Example")),
            new DetailsWire.RwfKill(
                new DetailsWire.RwfKillEntry(FIRST, 4, "2026-02-01T00:00:04Z"),
                new DetailsWire.RwfDeath(bot, alice, "trooper", "Example")),
            new DetailsWire.RwfKill(
                new DetailsWire.RwfKillEntry(SECOND, 0, "2026-01-01T08:00:00Z"),
                new DetailsWire.RwfDeath(null, bot, null, "Example")));
    assertThat(JsonMapper.builder().build().writeValueAsString(sent(true)))
        .doesNotContain("\"x\"", "\"y\"", "\"z\"", BOT);
  }

  @Test
  void everyPageOfTheLogIsRead() {
    int each = RwfKillDetails.LOG_PAGE;
    for (int sequence = 0; sequence < each; sequence++) {
      log(FIRST, sequence, "2026-02-01T00:00:00Z", new Fight("kill", ALICE, BOB, "longbow"));
      log(SECOND, sequence, "2026-02-01T00:00:00Z", new Fight("kill", BOB, ALICE, "longbow"));
    }

    assertThat(sent(true)).hasSize(each * 2).doesNotHaveDuplicates();
  }

  /** An older storm-stats would refuse the event. */
  @Test
  void nothingIsSentUntilStatsTakesKills() {
    log(FIRST, 0, "2026-02-01T00:00:00Z", new Fight("kill", ALICE, BOB, "longbow"));

    assertThat(sent(false)).isEmpty();
    assertThat(sent(true)).hasSize(1);
  }

  private List<DetailsWire.RwfKill> sent(boolean supported) {
    var details =
        new RwfKillDetails(
            new JooqSndAnalyticsRead(database), () -> CompletableFuture.completedFuture(supported));
    return details.streams().getFirst().read().get().join().stream()
        .map(row -> (DetailsWire.RwfKill) row.value())
        .toList();
  }

  private void log(String match, int sequence, String at, Fight fight) {
    database
        .write(dsl ->
            dsl.execute(
                "INSERT INTO snd_match_event (match_id, seq, at, kind, actor, target, kit, cause, x, y, z, data) VALUES (?, ?, ?, ?, ?, ?, ?, 'Example', 1, 2, 3, '{}')",
                match,
                sequence,
                Instant.parse(at).toEpochMilli(),
                fight.kind(),
                fight.actor(),
                fight.target(),
                fight.kit()))
        .join();
  }
}
