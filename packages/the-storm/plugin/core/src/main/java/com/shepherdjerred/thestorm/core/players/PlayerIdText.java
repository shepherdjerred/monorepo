package com.shepherdjerred.thestorm.core.players;

import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;

/** Player IDs in command input and generated text. */
public final class PlayerIdText {

  private static final Pattern PLAYER_ID =
      Pattern.compile("(?i)\\b[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\\b");

  private PlayerIdText() {}

  /** Accept only canonical hyphenated UUIDs as player targets. */
  public static Optional<UUID> parse(String token) {
    return token.length() == 36 && PLAYER_ID.matcher(token).matches()
        ? Optional.of(UUID.fromString(token))
        : Optional.empty();
  }

  /** Uses the same placeholder as the player-name directory. */
  public static String redact(String text) {
    return PLAYER_ID.matcher(text).replaceAll(PlayerNames.UNKNOWN);
  }
}
