package com.shepherdjerred.thestorm.voice.domain;

import java.util.Optional;

/** Who a player allows to reach them over Simple Voice Chat. */
public enum VoiceAudience {
  EVERYONE("everyone"),
  TOWN_AND_FRIENDS("town_and_friends"),
  FRIENDS("friends"),
  OFF("off");

  private final String id;

  VoiceAudience(String id) {
    this.id = id;
  }

  public String id() {
    return id;
  }

  public static Optional<VoiceAudience> fromId(String id) {
    for (var value : values()) {
      if (value.id.equals(id)) {
        return Optional.of(value);
      }
    }
    return Optional.empty();
  }
}
