package com.shepherdjerred.thestorm.skills.app;

import com.shepherdjerred.thestorm.skills.domain.Skill;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Asynchronous progress and ranking API for commands and other modules. */
public interface SkillLevels {
  CompletableFuture<SkillProgress> progress(UUID playerId);

  CompletableFuture<Map<UUID, SkillProgress>> progressForAll(Collection<UUID> playerIds);

  CompletableFuture<List<RankedSkillPlayer>> top(int limit);

  CompletableFuture<List<RankedSkillPlayer>> topBySkill(Skill skill, int limit);

  CompletableFuture<SkillProgress> award(UUID playerId, String name, Skill skill, int experience);

  /** Remembers an XP-bearing block placed by a player, including across server restarts. */
  CompletableFuture<Boolean> markPlaced(BlockPosition position);

  /** Removes a placed-block marker; true if the broken block was player-placed. */
  CompletableFuture<Boolean> wasPlacedAndForget(BlockPosition position);

  /** Removes placed-block markers at {@code positions}; returns those that were player-placed. */
  default CompletableFuture<Set<BlockPosition>> wasPlacedAndForgetAll(
      List<BlockPosition> positions) {
    if (positions.isEmpty()) {
      return CompletableFuture.completedFuture(Set.of());
    }
    CompletableFuture<Set<BlockPosition>> acc = CompletableFuture.completedFuture(new HashSet<>());
    for (var position : positions) {
      acc =
          acc.thenCombine(
              wasPlacedAndForget(position),
              (placed, wasPlaced) -> {
                if (wasPlaced) {
                  placed.add(position);
                }
                return placed;
              });
    }
    return acc.thenApply(Set::copyOf);
  }

  /** Atomically transfers placed-block markers; true if any source was marked. */
  CompletableFuture<Boolean> movePlaced(List<BlockMove> moves);

  /** Clears placed-block markers at {@code positions}; returns the number of rows removed. */
  CompletableFuture<Integer> clearPlaced(List<BlockPosition> positions);

  /** Moves placed provenance off its source coordinate when a block begins falling. */
  CompletableFuture<Boolean> launchFalling(BlockPosition source, UUID entityId);

  /** Transfers an airborne marker to its landed block, if the source was placed. */
  CompletableFuture<Boolean> landFalling(UUID entityId, BlockPosition destination);

  /** Clears provenance when a carried or falling block disappears without placement. */
  CompletableFuture<Boolean> forgetFalling(UUID entityId);
}
