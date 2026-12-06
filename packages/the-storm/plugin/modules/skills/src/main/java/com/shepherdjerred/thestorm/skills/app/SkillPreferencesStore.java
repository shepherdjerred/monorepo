package com.shepherdjerred.thestorm.skills.app;

import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Asynchronous storage port for per-player skill UI and trigger preferences. */
public interface SkillPreferencesStore {

  /** Loads the player's preferences, returning {@link SkillPreferences#defaults()} if unset. */
  CompletableFuture<SkillPreferences> get(UUID playerId);

  /** Persists the player's preferences and returns the saved value. */
  CompletableFuture<SkillPreferences> save(UUID playerId, SkillPreferences preferences);
}
