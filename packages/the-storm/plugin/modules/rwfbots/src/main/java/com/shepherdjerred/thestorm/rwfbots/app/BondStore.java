package com.shepherdjerred.thestorm.rwfbots.app;

import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondRecord;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Where player-personality bond records and episodic memories live between matches. All calls run
 * off the main thread; callers complete the futures back onto it.
 */
public interface BondStore {

  /** Every stored bond record, with its episodic memories attached. */
  CompletableFuture<List<BondRecord>> loadAll();

  /**
   * Writes {@code bonds}, replacing earlier rows and memories for the same player-personality
   * pairs.
   */
  CompletableFuture<Void> save(Collection<BondRecord> bonds);

  /** Deletes all stored bond records and memories belonging to {@code player}. */
  CompletableFuture<Void> deleteForPlayer(UUID player);
}
