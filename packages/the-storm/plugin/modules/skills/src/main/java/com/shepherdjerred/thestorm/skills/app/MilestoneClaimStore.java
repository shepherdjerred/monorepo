package com.shepherdjerred.thestorm.skills.app;

import com.shepherdjerred.thestorm.skills.domain.MilestoneClaim;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Asynchronous storage port for awarded and claimed skill milestones. */
public interface MilestoneClaimStore {

  /** Lists all milestone claims recorded for {@code playerId}, ordered by award time. */
  CompletableFuture<List<MilestoneClaim>> list(UUID playerId);

  /** Looks up a specific milestone record for {@code playerId}. */
  CompletableFuture<Optional<MilestoneClaim>> get(UUID playerId, String milestoneKey);

  /**
   * Records a milestone as awarded if it has not already been awarded.
   *
   * @return {@code true} if newly awarded, {@code false} if already present
   */
  CompletableFuture<Boolean> award(UUID playerId, String milestoneKey);

  /**
   * Marks an awarded milestone as claimed if it is currently unclaimed.
   *
   * @return {@code true} if transitioned from unclaimed to claimed
   */
  CompletableFuture<Boolean> markClaimed(UUID playerId, String milestoneKey);
}
