package com.shepherdjerred.thestorm.tracks.adapter.db;

import static com.shepherdjerred.thestorm.tracks.adapter.db.generated.Tables.TRACKS_LEVEL;
import static com.shepherdjerred.thestorm.tracks.adapter.db.generated.Tables.TRACKS_PLAYER;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.tracks.app.TrackStatsRead;
import java.util.LinkedHashMap;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;
import org.jspecify.annotations.Nullable;

/** {@link TrackStatsRead} over the tracks SQLite tables. */
public final class JooqTrackStatsRead implements TrackStatsRead {

  private final StormDatabase database;

  public JooqTrackStatsRead(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<PlayerTrackSummary> playerSummary(UUID player) {
    return database.read(dsl -> readSummary(dsl, player.toString()));
  }

  @Override
  public CompletableFuture<Set<UUID>> knownPlayers() {
    return database.read(dsl ->
        Set.copyOf(
            dsl.select(TRACKS_PLAYER.PLAYER_ID)
                .from(TRACKS_PLAYER)
                .fetchSet(row -> UUID.fromString(row.value1()))));
  }

  private static PlayerTrackSummary readSummary(DSLContext dsl, String id) {
    var rows =
        dsl.select(TRACKS_LEVEL.TRACK, TRACKS_LEVEL.LEVEL)
            .from(TRACKS_LEVEL)
            .where(TRACKS_LEVEL.PLAYER_ID.eq(id))
            .orderBy(TRACKS_LEVEL.POSITION.asc())
            .fetch();
    if (rows.isEmpty()) {
      return PlayerTrackSummary.EMPTY;
    }
    var levels = new LinkedHashMap<String, Integer>();
    @Nullable String primaryTrack = null;
    for (var row : rows) {
      var track = row.value1();
      var level = row.value2();
      levels.put(track, level);
      if (primaryTrack == null && level > 0) {
        primaryTrack = track;
      }
    }
    return new PlayerTrackSummary(levels, primaryTrack);
  }
}
