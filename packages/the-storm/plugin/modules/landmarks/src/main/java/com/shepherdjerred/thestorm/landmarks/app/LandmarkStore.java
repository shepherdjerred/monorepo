package com.shepherdjerred.thestorm.landmarks.app;

import java.time.Instant;
import java.util.Collection;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** What one Skylands world remembers: wins, rewards not yet taken, and opened containers. */
public interface LandmarkStore {

  /** When each site that was won can be played again. */
  CompletableFuture<Map<String, Instant>> rests();

  /** Notes a win: the site rests, and every winner is owed a reward. One transaction. */
  CompletableFuture<Void> won(String site, Collection<UUID> winners, Instant ready);

  /** Every site that a player has ever won. */
  CompletableFuture<Set<String>> wins(UUID player);

  /** Takes everything a player is owed at a site. A second call finds nothing. */
  CompletableFuture<Owed> take(String site, UUID player);

  /** Gives back what {@link #take} took, when the player was gone before they got it. */
  CompletableFuture<Void> giveBack(String site, UUID player, Owed owed);

  /** Notes that a player opened a container. False when they had before. */
  CompletableFuture<Boolean> open(String container, UUID player, Instant now);

  /** Forgets that a player opened a container. */
  CompletableFuture<Void> close(String container, UUID player);

  CompletableFuture<Void> reset(UUID player);
}
