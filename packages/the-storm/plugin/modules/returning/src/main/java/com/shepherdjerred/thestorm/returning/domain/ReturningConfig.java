package com.shepherdjerred.thestorm.returning.domain;

import java.util.regex.Pattern;

/**
 * Repository-owned {@code plugins/TheStorm/returning.yml}: where the welcome back sends players.
 *
 * @param discordInviteUrl the registered {@code in-game} Discord invite, {@code
 *     https://discord.gg/<code>}
 * @param forumRegisterUrl the forum's registration page, an {@code https://} URL
 */
public record ReturningConfig(String discordInviteUrl, String forumRegisterUrl) {

  private static final Pattern DISCORD_INVITE =
      Pattern.compile("https://discord\\.gg/[A-Za-z0-9-]+");
  private static final Pattern HTTPS_URL =
      Pattern.compile("https://[a-z0-9.-]+(?:/[A-Za-z0-9/._-]*)?");

  public ReturningConfig {
    if (!DISCORD_INVITE.matcher(discordInviteUrl).matches()) {
      throw new IllegalArgumentException(
          "discordInviteUrl must be a https://discord.gg/<code> URL: " + discordInviteUrl);
    }
    if (!HTTPS_URL.matcher(forumRegisterUrl).matches()) {
      throw new IllegalArgumentException(
          "forumRegisterUrl must be an https:// URL: " + forumRegisterUrl);
    }
  }
}
