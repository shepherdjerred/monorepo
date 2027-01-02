package com.shepherdjerred.thestorm.arena.adapter.db;

import static com.shepherdjerred.thestorm.arena.adapter.db.generated.Tables.ARENA_DUEL_PRESETS;

import com.shepherdjerred.thestorm.arena.app.store.DuelPresets;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

public final class JooqDuelPresets implements DuelPresets {
  private static final JsonMapper JSON =
      JsonMapper.builder()
          .disable(DeserializationFeature.ACCEPT_FLOAT_AS_INT)
          .enable(
              DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES,
              DeserializationFeature.FAIL_ON_MISSING_CREATOR_PROPERTIES,
              DeserializationFeature.FAIL_ON_NULL_CREATOR_PROPERTIES,
              DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
          .build();

  private final StormDatabase database;

  public JooqDuelPresets(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<List<Entry>> list(UUID owner, Kind kind) {
    var table = ARENA_DUEL_PRESETS;
    return database.read(dsl ->
        dsl.selectFrom(table)
            .where(table.PLAYER.eq(owner.toString()).and(table.KIND.eq(kind.name())))
            .orderBy(table.LABEL)
            .fetch(row ->
                new Entry(kind, row.getLabel(), JSON.readValue(row.getContent(), Setup.class))));
  }

  @Override
  public CompletableFuture<Boolean> save(UUID owner, Entry entry, boolean overwrite) {
    var table = ARENA_DUEL_PRESETS;
    return database.write(dsl -> {
      var content = JSON.writeValueAsString(entry.setup());
      var insert =
          dsl.insertInto(table)
              .set(table.PLAYER, owner.toString())
              .set(table.KIND, entry.kind().name())
              .set(table.LABEL, entry.label())
              .set(table.CONTENT, content)
              .onConflict(table.PLAYER, table.KIND, table.LABEL);
      if (overwrite) return insert.doUpdate().set(table.CONTENT, content).execute() == 1;
      return insert.doNothing().execute() == 1;
    });
  }

  @Override
  public CompletableFuture<Void> delete(UUID owner, Kind kind, String label) {
    var table = ARENA_DUEL_PRESETS;
    return Writes.done(
        database.write(dsl ->
            dsl.deleteFrom(table)
                .where(
                    table
                        .PLAYER
                        .eq(owner.toString())
                        .and(table.KIND.eq(kind.name()))
                        .and(table.LABEL.eq(label)))
                .execute()));
  }
}
