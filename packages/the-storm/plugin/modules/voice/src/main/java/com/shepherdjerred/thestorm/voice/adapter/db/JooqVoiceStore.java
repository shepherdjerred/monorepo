package com.shepherdjerred.thestorm.voice.adapter.db;

import static com.shepherdjerred.thestorm.voice.adapter.db.generated.Tables.VOICE_PLAYER_PREFERENCE;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.voice.app.VoiceStore;
import com.shepherdjerred.thestorm.voice.domain.VoiceAudience;
import com.shepherdjerred.thestorm.voice.domain.VoicePreference;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** SQLite persistence for per-player voice preferences. */
public final class JooqVoiceStore implements VoiceStore {

  private final StormDatabase database;

  public JooqVoiceStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Map<UUID, VoicePreference>> loadAll() {
    return database.read(dsl -> {
      var loaded = new HashMap<UUID, VoicePreference>();
      dsl.selectFrom(VOICE_PLAYER_PREFERENCE)
          .forEach(row -> {
            var player = UUID.fromString(row.getPlayer());
            var audience =
                VoiceAudience.fromId(row.getAudience())
                    .orElseThrow(() ->
                        new IllegalStateException(
                            "Unknown stored voice audience: " + row.getAudience()));
            loaded.put(player, new VoicePreference(audience, row.getNoticeSeen() == 1));
          });
      return Map.copyOf(loaded);
    });
  }

  @Override
  public CompletableFuture<Void> save(UUID player, VoicePreference preference) {
    var noticeSeen = preference.noticeSeen() ? 1 : 0;
    return database
        .write(dsl ->
            dsl.insertInto(VOICE_PLAYER_PREFERENCE)
                .set(VOICE_PLAYER_PREFERENCE.PLAYER, player.toString())
                .set(VOICE_PLAYER_PREFERENCE.AUDIENCE, preference.audience().id())
                .set(VOICE_PLAYER_PREFERENCE.NOTICE_SEEN, noticeSeen)
                .onConflict(VOICE_PLAYER_PREFERENCE.PLAYER)
                .doUpdate()
                .set(VOICE_PLAYER_PREFERENCE.AUDIENCE, preference.audience().id())
                .set(VOICE_PLAYER_PREFERENCE.NOTICE_SEEN, noticeSeen)
                .execute())
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Void> delete(UUID player) {
    return database
        .write(dsl ->
            dsl.deleteFrom(VOICE_PLAYER_PREFERENCE)
                .where(VOICE_PLAYER_PREFERENCE.PLAYER.eq(player.toString()))
                .execute())
        .thenAccept(ignored -> {});
  }
}
