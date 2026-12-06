package com.shepherdjerred.thestorm.skills.app;

import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillLoadout;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Asynchronous storage port for per-skill active ability and specialization loadouts. */
public interface SkillLoadoutStore {

  /**
   * Loads a player's loadout for {@code skill}, returning {@link SkillLoadout#empty()} if unset.
   */
  CompletableFuture<SkillLoadout> get(UUID playerId, Skill skill);

  /** Loads all saved loadouts for {@code playerId}. */
  CompletableFuture<Map<Skill, SkillLoadout>> getAll(UUID playerId);

  /** Persists a player's loadout for {@code skill} and returns the saved value. */
  CompletableFuture<SkillLoadout> save(UUID playerId, Skill skill, SkillLoadout loadout);
}
