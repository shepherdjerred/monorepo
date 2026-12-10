package com.shepherdjerred.thestorm.discord.app;

import java.util.regex.Pattern;

/**
 * {@code owner} section of {@code discord.yml}: the server owner, who receives ticket DMs and runs
 * the host presence.
 *
 * @param discordUserId the owner's Discord user id (a snowflake)
 */
public record OwnerConfig(String discordUserId) {

  private static final Pattern SNOWFLAKE = Pattern.compile("[0-9]{17,20}");

  public OwnerConfig {
    if (!SNOWFLAKE.matcher(discordUserId).matches() || !fitsInLong(discordUserId)) {
      throw new IllegalArgumentException(
          "owner.discordUserId must be a Discord snowflake: " + discordUserId);
    }
  }

  private static boolean fitsInLong(String digits) {
    try {
      Long.parseLong(digits);
      return true;
    } catch (NumberFormatException tooLarge) {
      return false;
    }
  }

  /** The owner's Discord user id as a number. */
  public long discordUserIdLong() {
    return Long.parseLong(discordUserId);
  }
}
