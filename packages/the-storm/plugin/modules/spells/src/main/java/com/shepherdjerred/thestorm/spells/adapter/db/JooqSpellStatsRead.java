package com.shepherdjerred.thestorm.spells.adapter.db;

import static com.shepherdjerred.thestorm.spells.adapter.db.generated.Tables.SPELLS_FOCUS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.spells.app.SpellStatsRead;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** {@link SpellStatsRead} over the spells SQLite tables. */
public final class JooqSpellStatsRead implements SpellStatsRead {

  private final StormDatabase database;

  public JooqSpellStatsRead(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Integer> focusCount(UUID player) {
    return database.read(
        dsl -> dsl.fetchCount(SPELLS_FOCUS, SPELLS_FOCUS.PLAYER_ID.eq(player.toString())));
  }
}
