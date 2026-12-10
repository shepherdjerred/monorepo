package com.shepherdjerred.thestorm.returning.app;

import static java.util.concurrent.CompletableFuture.completedFuture;

import com.shepherdjerred.thestorm.returning.domain.LegacyGrant;
import com.shepherdjerred.thestorm.returning.domain.LegacyProfile;
import com.shepherdjerred.thestorm.returning.domain.LegacyRoster;
import java.util.Collection;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;

/**
 * The roster plus an in-memory copy of every staff grant, loaded once at enable and kept in step
 * with the store as grants change. Reads never touch the database.
 */
public final class LegacyRegistry implements LegacyPlayers {

  /** What {@link #add} did. */
  public enum Granted {
    GRANTED,
    ON_ROSTER,
    ALREADY_GRANTED
  }

  /** What {@link #remove} did. */
  public enum Revoked {
    REVOKED,
    ON_ROSTER,
    NOT_GRANTED
  }

  private final LegacyRoster roster;
  private final LegacyGrants store;
  private final Map<UUID, LegacyGrant> grants = new ConcurrentHashMap<>();

  public LegacyRegistry(LegacyRoster roster, LegacyGrants store, Collection<LegacyGrant> loaded) {
    this.roster = roster;
    this.store = store;
    for (var grant : loaded) {
      if (grants.putIfAbsent(grant.player(), grant) != null) {
        throw new IllegalStateException("Duplicate legacy grant for " + grant.player());
      }
    }
  }

  @Override
  public boolean isLegacy(UUID player) {
    return roster.contains(player) || grants.containsKey(player);
  }

  @Override
  public Optional<LegacyProfile> profile(UUID player) {
    return roster.profile(player);
  }

  @Override
  public Optional<LegacyGrant> grant(UUID player) {
    return Optional.ofNullable(grants.get(player));
  }

  /** The bundled roster. */
  public LegacyRoster roster() {
    return roster;
  }

  /** How many staff grants are cached. */
  public int grantCount() {
    return grants.size();
  }

  /** Saves a grant unless the player is already legacy, then caches it. */
  public CompletableFuture<Granted> add(LegacyGrant grant) {
    if (roster.contains(grant.player())) {
      return completedFuture(Granted.ON_ROSTER);
    }
    if (grants.containsKey(grant.player())) {
      return completedFuture(Granted.ALREADY_GRANTED);
    }
    return store
        .grant(grant)
        .thenApply(saved -> {
          if (!saved) {
            return Granted.ALREADY_GRANTED;
          }
          grants.put(grant.player(), grant);
          return Granted.GRANTED;
        });
  }

  /** Removes a staff grant; the archived roster cannot be changed in game. */
  public CompletableFuture<Revoked> remove(UUID player) {
    if (roster.contains(player)) {
      return completedFuture(Revoked.ON_ROSTER);
    }
    if (!grants.containsKey(player)) {
      return completedFuture(Revoked.NOT_GRANTED);
    }
    return store
        .revoke(player)
        .thenApply(removed -> {
          grants.remove(player);
          return removed ? Revoked.REVOKED : Revoked.NOT_GRANTED;
        });
  }
}
