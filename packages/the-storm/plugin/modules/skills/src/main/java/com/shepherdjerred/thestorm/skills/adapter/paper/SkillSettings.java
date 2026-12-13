package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences.AbilityTrigger;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences.DefaultView;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.function.BiFunction;
import java.util.function.Function;

/**
 * Binds {@link SkillPreferences} to the shared settings registry. Reads and writes go through
 * {@link SkillRuntime}, like the Skills preferences menu, so both always agree.
 */
final class SkillSettings {

  private SkillSettings() {}

  /**
   * One field of the preferences record.
   *
   * @param read the field as a setting value
   * @param write a copy of the preferences with the field changed
   */
  private record Field(
      Function<SkillPreferences, SettingValue> read,
      BiFunction<SkillPreferences, SettingValue, SkillPreferences> write) {}

  static void bind(SettingsRegistry registry, SkillRuntime runtime) {
    var defaults = SkillPreferences.defaults();
    fields()
        .forEach((key, field) -> {
          registry.requireDefault(key, field.read().apply(defaults));
          registry.bindOffline(key, binding(runtime, field));
        });
  }

  private static Map<String, Field> fields() {
    var fields = new LinkedHashMap<String, Field>();
    fields.put(
        "skills.default_view",
        new Field(
            prefs -> SettingValue.choice(prefs.defaultView().name().toLowerCase(Locale.ROOT)),
            (prefs, value) ->
                prefs.withDefaultView(
                    DefaultView.valueOf(SettingBinding.choice(value).toUpperCase(Locale.ROOT)))));
    fields.put(
        "skills.xp_action_bar",
        new Field(
            prefs -> SettingValue.of(prefs.actionBarXp()),
            (prefs, value) -> prefs.withActionBarXp(SettingBinding.on(value))));
    fields.put(
        "skills.boss_bar",
        new Field(
            prefs -> SettingValue.of(prefs.bossBarEnabled()),
            (prefs, value) -> prefs.withBossBarEnabled(SettingBinding.on(value))));
    fields.put(
        "skills.sounds",
        new Field(
            prefs -> SettingValue.of(prefs.soundsEnabled()),
            (prefs, value) -> prefs.withSoundsEnabled(SettingBinding.on(value))));
    fields.put(
        "skills.chat_notifications",
        new Field(
            prefs -> SettingValue.of(prefs.chatNotifications()),
            (prefs, value) -> prefs.withChatNotifications(SettingBinding.on(value))));
    fields.put(
        "skills.enabled",
        new Field(
            prefs -> SettingValue.of(prefs.skillsEnabled()),
            (prefs, value) -> prefs.withSkillsEnabled(SettingBinding.on(value))));
    fields.put(
        "skills.ability_trigger",
        new Field(
            prefs -> SettingValue.choice(prefs.abilityTrigger().name().toLowerCase(Locale.ROOT)),
            (prefs, value) ->
                prefs.withAbilityTrigger(
                    AbilityTrigger.valueOf(
                        SettingBinding.choice(value).toUpperCase(Locale.ROOT)))));
    return fields;
  }

  private static SettingBinding binding(SkillRuntime runtime, Field field) {
    return SettingBinding.of(
        player ->
            runtime
                .storedPreferences(player)
                .thenApply(prefs -> new SettingState.Available(field.read().apply(prefs))),
        (player, value) ->
            runtime
                .updatePreferences(player, prefs -> field.write().apply(prefs, value))
                .thenApply(saved -> Result.ok(field.read().apply(saved))));
  }
}
