package com.shepherdjerred.thestorm.towns.domain.area;

import java.util.Locale;

/** Where a player sees enter and leave messages. Chat until they choose otherwise. */
public enum AreaMessageMode {
  CHAT,
  TITLE,
  ACTIONBAR,
  OFF;

  /** What a player who never chose sees. */
  public static final AreaMessageMode DEFAULT = CHAT;

  /** The lowercase word players type and the player's data stores, such as {@code actionbar}. */
  public String id() {
    return name().toLowerCase(Locale.ROOT);
  }

  /**
   * The mode stored as {@code id}. Only the exact lowercase ids this enum writes are accepted, so a
   * corrupt stored value fails loudly instead of quietly becoming chat.
   */
  public static AreaMessageMode parse(String id) {
    for (var mode : values()) {
      if (mode.id().equals(id)) {
        return mode;
      }
    }
    throw new IllegalArgumentException("unknown area message mode: " + id);
  }
}
