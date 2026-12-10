package com.shepherdjerred.thestorm.returning.domain;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/**
 * A staff assertion that a player the archives missed did play The Storm before 2026.
 *
 * @param player the player's Minecraft account
 * @param name the account name when the grant was made
 * @param reason the evidence staff gave, if any
 * @param grantedBy the granting staff member's UUID, or {@code console}
 * @param grantedAt when the grant was made
 */
public record LegacyGrant(
    UUID player, String name, Optional<String> reason, String grantedBy, Instant grantedAt) {

  /** The {@link #grantedBy} value for grants made from the server console. */
  public static final String CONSOLE = "console";
}
