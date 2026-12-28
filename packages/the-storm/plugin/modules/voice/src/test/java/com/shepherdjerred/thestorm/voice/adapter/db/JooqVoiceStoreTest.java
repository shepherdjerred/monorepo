package com.shepherdjerred.thestorm.voice.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.voice.VoiceModule;
import com.shepherdjerred.thestorm.voice.domain.VoiceAudience;
import com.shepherdjerred.thestorm.voice.domain.VoicePreference;
import java.nio.file.Path;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqVoiceStoreTest {

  @Test
  void roundTripsAudienceNoticeStateAndReset(@TempDir Path dir) {
    try (var db = StormDatabase.open(dir.resolve("voice.db"))) {
      db.migrate("voice", VoiceModule.class.getClassLoader());
      var store = new JooqVoiceStore(db);
      var player = UUID.randomUUID();

      store.save(player, new VoicePreference(VoiceAudience.TOWN_AND_FRIENDS, true)).join();
      assertThat(store.loadAll().join())
          .containsEntry(player, new VoicePreference(VoiceAudience.TOWN_AND_FRIENDS, true));

      store.save(player, new VoicePreference(VoiceAudience.OFF, true)).join();
      assertThat(store.loadAll().join())
          .containsEntry(player, new VoicePreference(VoiceAudience.OFF, true));

      store.delete(player).join();
      assertThat(store.loadAll().join()).doesNotContainKey(player);
    }
  }
}
