package com.shepherdjerred.thestorm.core.players;

import java.util.regex.Pattern;

/** Removes raw player IDs from generated text before humans see it. */
public final class PlayerIdText {

  private static final Pattern UUID =
      Pattern.compile("(?i)\\b[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\\b");

  private PlayerIdText() {}

  /** Uses the same placeholder as the player-name directory. */
  public static String redact(String text) {
    return UUID.matcher(text).replaceAll(PlayerNames.UNKNOWN);
  }
}
