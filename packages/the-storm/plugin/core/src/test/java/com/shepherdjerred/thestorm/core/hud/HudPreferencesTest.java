package com.shepherdjerred.thestorm.core.hud;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import java.nio.file.Path;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class HudPreferencesTest {
  @TempDir Path directory;

  @Test
  void serialWritesPersistByPlayerAndResetRestoresDefaults() {
    var player = UUID.randomUUID();
    var other = UUID.randomUUID();
    var file = directory.resolve("hud.db");
    try (var database = open(file)) {
      var preferences = new HudPreferences(database, Runnable::run, ignored -> {});
      preferences.load().join();
      var registry = registry(preferences);

      var quest = registry.set(player, "settings.hud.quest_sidebar", SettingValue.of(false));
      var combat = registry.set(player, "settings.hud.combat_bar", SettingValue.of(false));
      assertThat(registry.get(player, "settings.hud.combat_bar").join())
          .isEqualTo(new SettingState.Available(SettingValue.of(false)));
      quest.join();
      combat.join();
      registry.set(other, "settings.hud.sounds", SettingValue.of(false)).join();
    }
    try (var database = open(file)) {
      var preferences = new HudPreferences(database, Runnable::run, ignored -> {});
      preferences.load().join();
      assertThat(preferences.enabled(player, HudPreferences.Key.QUEST_SIDEBAR)).isFalse();
      assertThat(preferences.enabled(player, HudPreferences.Key.COMBAT_BAR)).isFalse();
      assertThat(preferences.enabled(player, HudPreferences.Key.BOSS_BARS)).isTrue();
      assertThat(preferences.enabled(other, HudPreferences.Key.SOUNDS)).isFalse();

      preferences.reset(player).join();
      assertThat(preferences.enabled(player, HudPreferences.Key.QUEST_SIDEBAR)).isTrue();
      assertThat(preferences.enabled(player, HudPreferences.Key.COMBAT_BAR)).isTrue();
      assertThat(preferences.enabled(other, HudPreferences.Key.SOUNDS)).isFalse();
    }
    try (var database = open(file)) {
      var preferences = new HudPreferences(database, Runnable::run, ignored -> {});
      preferences.load().join();
      assertThat(preferences.enabled(player, HudPreferences.Key.COMBAT_BAR)).isTrue();
      assertThat(preferences.enabled(other, HudPreferences.Key.SOUNDS)).isFalse();
    }
  }

  private static StormDatabase open(Path file) {
    var database = StormDatabase.open(file);
    database.migrate("core", HudPreferencesTest.class.getClassLoader());
    return database;
  }

  private static SettingsRegistry registry(HudPreferences preferences) {
    var registry = SettingsRegistry.bundled(Runnable::run);
    preferences.bind(registry);
    registry.complete(Set.of("settings"));
    return registry;
  }
}
