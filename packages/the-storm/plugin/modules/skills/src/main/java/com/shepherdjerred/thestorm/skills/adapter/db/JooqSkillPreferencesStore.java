package com.shepherdjerred.thestorm.skills.adapter.db;

import static com.shepherdjerred.thestorm.skills.adapter.db.generated.Tables.SKILLS_PREFERENCES;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.skills.app.SkillPreferencesStore;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** jOOQ-backed persistence for per-player skill UI and trigger preferences. */
public final class JooqSkillPreferencesStore implements SkillPreferencesStore {

  private final StormDatabase database;

  public JooqSkillPreferencesStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<SkillPreferences> get(UUID playerId) {
    var id = playerId.toString();
    return database.read(dsl ->
        dsl.select(
                SKILLS_PREFERENCES.DEFAULT_VIEW,
                SKILLS_PREFERENCES.ACTION_BAR_XP,
                SKILLS_PREFERENCES.BOSS_BAR_ENABLED,
                SKILLS_PREFERENCES.SOUNDS_ENABLED,
                SKILLS_PREFERENCES.ABILITY_TRIGGER,
                SKILLS_PREFERENCES.CHAT_NOTIFICATIONS,
                SKILLS_PREFERENCES.SKILLS_ENABLED,
                SKILLS_PREFERENCES.HINT_SHOWN)
            .from(SKILLS_PREFERENCES)
            .where(SKILLS_PREFERENCES.PLAYER_ID.eq(id))
            .fetchOptional(row ->
                new SkillPreferences(
                    SkillPreferences.DefaultView.valueOf(row.value1()),
                    row.value2() != 0,
                    row.value3() != 0,
                    row.value4() != 0,
                    SkillPreferences.AbilityTrigger.valueOf(row.value5()),
                    row.value6() != 0,
                    row.value7() != 0,
                    row.value8() != 0))
            .orElseGet(SkillPreferences::defaults));
  }

  @Override
  public CompletableFuture<SkillPreferences> save(UUID playerId, SkillPreferences preferences) {
    var id = playerId.toString();
    return database.write(dsl -> {
      JooqSkillLevels.ensurePlayerRow(dsl, id);
      int actionBar = preferences.actionBarXp() ? 1 : 0;
      int bossBar = preferences.bossBarEnabled() ? 1 : 0;
      int sounds = preferences.soundsEnabled() ? 1 : 0;
      int chat = preferences.chatNotifications() ? 1 : 0;
      int enabled = preferences.skillsEnabled() ? 1 : 0;
      int hint = preferences.hintShown() ? 1 : 0;
      dsl.insertInto(SKILLS_PREFERENCES)
          .set(SKILLS_PREFERENCES.PLAYER_ID, id)
          .set(SKILLS_PREFERENCES.DEFAULT_VIEW, preferences.defaultView().name())
          .set(SKILLS_PREFERENCES.ACTION_BAR_XP, actionBar)
          .set(SKILLS_PREFERENCES.BOSS_BAR_ENABLED, bossBar)
          .set(SKILLS_PREFERENCES.SOUNDS_ENABLED, sounds)
          .set(SKILLS_PREFERENCES.ABILITY_TRIGGER, preferences.abilityTrigger().name())
          .set(SKILLS_PREFERENCES.CHAT_NOTIFICATIONS, chat)
          .set(SKILLS_PREFERENCES.SKILLS_ENABLED, enabled)
          .set(SKILLS_PREFERENCES.HINT_SHOWN, hint)
          .onConflict(SKILLS_PREFERENCES.PLAYER_ID)
          .doUpdate()
          .set(SKILLS_PREFERENCES.DEFAULT_VIEW, preferences.defaultView().name())
          .set(SKILLS_PREFERENCES.ACTION_BAR_XP, actionBar)
          .set(SKILLS_PREFERENCES.BOSS_BAR_ENABLED, bossBar)
          .set(SKILLS_PREFERENCES.SOUNDS_ENABLED, sounds)
          .set(SKILLS_PREFERENCES.ABILITY_TRIGGER, preferences.abilityTrigger().name())
          .set(SKILLS_PREFERENCES.CHAT_NOTIFICATIONS, chat)
          .set(SKILLS_PREFERENCES.SKILLS_ENABLED, enabled)
          .set(SKILLS_PREFERENCES.HINT_SHOWN, hint)
          .execute();
      return preferences;
    });
  }
}
