package com.shepherdjerred.thestorm.voice.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.voice.app.VoicePreferenceService;
import com.shepherdjerred.thestorm.voice.domain.VoiceAudience;
import com.shepherdjerred.thestorm.voice.domain.VoiceCopy;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Binds {@code voice.audience} to {@link SettingsRegistry} for {@code /settings} and web sync. */
public final class VoiceSettings {

  public static final String AUDIENCE_KEY = "voice.audience";

  private final VoicePreferenceService preferences;

  private VoiceSettings(VoicePreferenceService preferences) {
    this.preferences = preferences;
  }

  public static void bind(VoicePreferenceService preferences, SettingsRegistry registry) {
    new VoiceSettings(preferences).register(registry);
  }

  private void register(SettingsRegistry registry) {
    registry.requireDefault(AUDIENCE_KEY, SettingValue.choice(VoiceAudience.EVERYONE.id()));
    registry.bindOffline(AUDIENCE_KEY, SettingBinding.of(this::readAudience, this::writeAudience));
  }

  private CompletableFuture<SettingState> readAudience(UUID player) {
    if (!preferences.ready()) {
      return SettingBinding.unavailable(VoiceCopy.settingsLoading());
    }
    return SettingBinding.available(
        SettingValue.choice(preferences.preference(player).audience().id()));
  }

  private CompletableFuture<Result<SettingValue, String>> writeAudience(
      UUID player, SettingValue value) {
    var audience = VoiceAudience.fromId(SettingBinding.choice(value)).orElseThrow();
    return preferences
        .setAudience(player, audience)
        .thenApply(outcome ->
            switch (outcome) {
              case Result.Ok<VoiceAudience, String>(var saved) ->
                  Result.ok(SettingValue.choice(saved.id()));
              case Result.Err<VoiceAudience, String>(var problem) -> Result.err(problem);
            });
  }
}
