package com.shepherdjerred.thestorm.discord.app;

import java.util.Optional;
import java.util.UUID;

/** Discord accounts linked to players, as the relay reads them. Thread-safe. */
public interface LinkedAccounts {

  /** The linked Discord user, if the player asked for this category of message. */
  Optional<Long> dmTarget(UUID player, DmCategory category);

  /** The player {@code discordUser} is linked to, if any. */
  Optional<UUID> playerOf(long discordUser);
}
