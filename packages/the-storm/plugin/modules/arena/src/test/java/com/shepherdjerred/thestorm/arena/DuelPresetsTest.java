package com.shepherdjerred.thestorm.arena;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import com.shepherdjerred.thestorm.arena.adapter.db.JooqDuelPresets;
import com.shepherdjerred.thestorm.arena.adapter.db.JooqPlayerReset;
import com.shepherdjerred.thestorm.arena.app.store.DuelPresets.Entry;
import com.shepherdjerred.thestorm.arena.app.store.DuelPresets.Kind;
import com.shepherdjerred.thestorm.arena.app.store.DuelPresets.Setup;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelItem;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelRules;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class DuelPresetsTest {
  @TempDir Path directory;
  private static final DuelItem BOW = new DuelItem("BOW", 1, "", Map.of("minecraft:power", 3));
  private static final DuelRules STANDARD = DuelRules.defaults(Duel.Size.TWO, Duel.Gear.BYO);

  @Test
  void kitDefinitionIsFrozenWhenSavedAndOnlyByoPermitsAbilities() {
    var inventory = new HashMap<Integer, DuelItem>();
    inventory.put(8, BOW);
    var kit = STANDARD.withKit(inventory).with("visibility", "private").with("size", "1v1");
    inventory.clear();
    assertThat(kit.lobby().custom()).containsExactlyEntriesOf(Map.of(8, BOW));
    assertThat(kit.gear()).isEqualTo(Duel.Gear.CUSTOM);
    assertThat(kit.skills()).isFalse();
    assertThat(kit.spells()).isFalse();
    assertThatIllegalArgumentException().isThrownBy(() -> kit.with("skills", "on"));
    assertThatIllegalArgumentException().isThrownBy(() -> kit.withKit(Map.of()));
    assertThatIllegalArgumentException().isThrownBy(() -> kit.withKit(Map.of(41, BOW)));
    assertThat(kit.with("gear", "fair").lobby().custom()).isEmpty();
  }

  @Test
  void personalPresetsSurviveRestartAndSupportOverwritesCopiesAndReset() {
    var owner = UUID.randomUUID();
    var other = UUID.randomUUID();
    var file = directory.resolve("presets.db");
    var kit =
        new Setup(
            "fort-ember",
            STANDARD
                .withKit(Map.of(0, BOW, 7, new DuelItem("POTION", 1, "HEALING", Map.of())))
                .with("lives", "3"));
    var first = new Entry(Kind.KIT, "TEST", kit);
    var second = new Entry(Kind.MATCH, "TEST", kit);
    var changed = new Entry(Kind.MATCH, "TEST", new Setup("random", STANDARD));
    try (var db = StormDatabase.open(file)) {
      db.migrate("arena", getClass().getClassLoader());
      var store = new JooqDuelPresets(db);
      assertThat(store.save(owner, first, false).join()).isTrue();
      assertThat(store.save(owner, second, false).join()).isTrue();
      assertThat(store.save(owner, changed, false).join()).isFalse();
      assertThat(store.list(other, Kind.MATCH).join()).isEmpty();
      assertThat(store.save(other, second, false).join()).isTrue();
    }
    try (var db = StormDatabase.open(file)) {
      var store = new JooqDuelPresets(db);
      assertThat(store.list(owner, Kind.KIT).join()).containsExactly(first);
      assertThat(store.list(owner, Kind.MATCH).join()).containsExactly(second);
      assertThat(store.save(owner, changed, true).join()).isTrue();
      assertThat(store.list(owner, Kind.MATCH).join()).containsExactly(changed);
      store.delete(owner, Kind.MATCH, "TEST").join();
      assertThat(store.list(owner, Kind.MATCH).join()).isEmpty();
      new JooqPlayerReset(db).reset(owner).join();
      assertThat(store.list(owner, Kind.KIT).join()).isEmpty();
      assertThat(store.list(other, Kind.MATCH).join()).containsExactly(second);
    }
  }
}
