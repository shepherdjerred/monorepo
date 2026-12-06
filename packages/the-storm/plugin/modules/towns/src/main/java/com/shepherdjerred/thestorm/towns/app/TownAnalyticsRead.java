package com.shepherdjerred.thestorm.towns.app;

import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

/** Read-only analytics over towns, claims, leases and personal PvP settings for other modules. */
public interface TownAnalyticsRead {

  /** Directory entry for one town, camp, or heritage custody settlement. */
  record TownDirectoryEntry(
      UUID townId,
      String name,
      String kind,
      int governorLevel,
      Instant createdAt,
      @Nullable UUID ownerUuid,
      int members,
      int claims,
      @Nullable String homeWorld,
      @Nullable Integer homeX,
      @Nullable Integer homeZ,
      int activeLeases) {}

  /** Per-player towns metadata outside town membership. */
  record PlayerTownExtras(@Nullable Boolean pvpOptIn, int marketParcelsOwned) {}

  /** All stored towns, camps, and heritage settlements with member, claim and lease counts. */
  CompletableFuture<List<TownDirectoryEntry>> directory();

  /** Personal PvP opt-in state and active market parcel count for {@code player} at {@code now}. */
  CompletableFuture<PlayerTownExtras> playerExtras(UUID player, Instant now);

  /** Distinct player UUIDs belonging to any stored town or camp. */
  CompletableFuture<Set<UUID>> knownPlayers();
}
