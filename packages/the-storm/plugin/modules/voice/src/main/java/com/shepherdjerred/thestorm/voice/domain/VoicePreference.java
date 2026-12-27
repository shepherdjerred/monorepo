package com.shepherdjerred.thestorm.voice.domain;

/** Stored per-player voice chat preference and ground-rules notice state. */
public record VoicePreference(VoiceAudience audience, boolean noticeSeen) {

  public static final VoicePreference DEFAULT = new VoicePreference(VoiceAudience.EVERYONE, false);

  public VoicePreference withAudience(VoiceAudience next) {
    return new VoicePreference(next, noticeSeen);
  }

  public VoicePreference withNoticeSeen() {
    return new VoicePreference(audience, true);
  }
}
