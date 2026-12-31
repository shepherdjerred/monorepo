package com.shepherdjerred.thestorm.essentials.adapter.db;

import static com.shepherdjerred.thestorm.essentials.adapter.db.generated.Tables.ESSENTIALS_PLAYERS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.essentials.app.EssentialsNameRead;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** {@link EssentialsNameRead} over {@code essentials_players}. */
public final class JooqEssentialsNameRead implements EssentialsNameRead {

  private final StormDatabase database;

  public JooqEssentialsNameRead(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<List<RecordedName>> recordedNames() {
    return database.read(dsl ->
        dsl.selectFrom(ESSENTIALS_PLAYERS)
            .fetch(row ->
                new RecordedName(
                    UUID.fromString(row.getPlayer()),
                    row.getLastName(),
                    Instant.ofEpochMilli(row.getLastSeenAt()))));
  }
}
