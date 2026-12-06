package com.shepherdjerred.thestorm.discord.app;

import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Read-only Discord link status for cross-module readers. Exposes only whether players are linked,
 * never Discord user IDs.
 */
public interface DiscordLinkRead {

  /** Whether {@code player} currently has a linked Discord account. */
  CompletableFuture<Boolean> isLinked(UUID player);

  /** Every player UUID that currently has a linked Discord account. */
  CompletableFuture<Set<UUID>> allLinkedPlayers();
}
