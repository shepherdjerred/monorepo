package com.shepherdjerred.thestorm.tracks.adapter.db;

import static com.shepherdjerred.thestorm.tracks.app.Track.GOVERNOR;
import static com.shepherdjerred.thestorm.tracks.app.Track.MECHANIC;
import static com.shepherdjerred.thestorm.tracks.app.Track.SPELLCASTER;
import static com.shepherdjerred.thestorm.tracks.domain.Progressions.owning;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.tracks.app.TrackStatsRead.PlayerTrackSummary;
import com.shepherdjerred.thestorm.tracks.domain.TrackProgress;
import java.nio.file.Path;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqTrackStatsReadTest {

  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);

  @TempDir Path directory;
  private StormDatabase database;
  private JooqTrackStore store;
  private JooqTrackStatsRead stats;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("tracks.db"));
    database.migrate("tracks", getClass().getClassLoader());
    store = new JooqTrackStore(database);
    stats = new JooqTrackStatsRead(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void unknownPlayerReturnsEmptySummaryAndNoKnownPlayers() {
    assertThat(stats.playerSummary(ALICE).join()).isEqualTo(PlayerTrackSummary.EMPTY);
    assertThat(stats.knownPlayers().join()).isEmpty();
  }

  @Test
  void readsTrackLevelsPrimaryTrackAndKnownPlayers() {
    assertThat(
            store
                .update(
                    ALICE,
                    ignored ->
                        Result.<TrackProgress, Void>ok(
                            owning(GOVERNOR, 4, MECHANIC, 1, SPELLCASTER, 3)))
                .join()
                .isOk())
        .isTrue();
    assertThat(
            store
                .update(BOB, ignored -> Result.<TrackProgress, Void>ok(owning(MECHANIC, 2)))
                .join()
                .isOk())
        .isTrue();

    var alice = stats.playerSummary(ALICE).join();
    assertThat(alice.primaryTrack()).isEqualTo("governor");
    assertThat(alice.levels())
        .containsExactlyInAnyOrderEntriesOf(Map.of("governor", 4, "mechanic", 1, "spellcaster", 3));

    var bob = stats.playerSummary(BOB).join();
    assertThat(bob.primaryTrack()).isEqualTo("mechanic");
    assertThat(bob.levels()).containsExactlyInAnyOrderEntriesOf(Map.of("mechanic", 2));

    assertThat(stats.knownPlayers().join()).containsExactlyInAnyOrder(ALICE, BOB);
  }
}
