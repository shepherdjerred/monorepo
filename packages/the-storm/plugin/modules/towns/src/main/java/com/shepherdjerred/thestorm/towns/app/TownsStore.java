package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.town.GuestPass;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownAlliance;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Where towns and claims are stored. Every method runs off the main thread. */
public interface TownsStore {

  /** Everything stored, ordered after every write already queued. */
  CompletableFuture<TownsSnapshot> loadAll();

  CompletableFuture<Void> editLand(LandEdit edit);

  /** Commits a receipt and optional changes to legacy claim trust or a guest pass together. */
  CompletableFuture<Void> saveAccess(LandReceipt receipt, Optional<Claim> claim);

  /** One immutable grant revision, with its predecessor when known. */
  CompletableFuture<Optional<LandReceipt>> landReceipt(UUID operation);

  /** Stores a new town and its members. */
  CompletableFuture<Void> createTown(Town town);

  /** Replaces a stored town's name, Governor level and members with {@code town}'s. */
  CompletableFuture<Void> saveTown(Town town);

  /** Saves a departure and releases personal land atomically. Locks stay with their owner. */
  CompletableFuture<Set<UUID>> saveDeparture(Town town, UUID departed);

  /** Deletes a town and records its treasury payout intent in the same transaction. */
  CompletableFuture<Void> deleteTown(TownPayout payout);

  /** Deletes a camp, releases its claims, and leaves {@code notices} for the next login. */
  CompletableFuture<Void> deleteCamp(UUID townId, Map<UUID, String> notices);

  /**
   * The notice waiting for {@code player}, if a camp lapsed or was deleted while they were away.
   */
  CompletableFuture<Optional<String>> notice(UUID player);

  /** Forgets {@code player}'s camp notice once they have been told. */
  CompletableFuture<Void> clearNotice(UUID player);

  /** Payout intents left by deleted towns, including after a crash. */
  CompletableFuture<List<TownPayout>> pendingPayouts();

  /** Retires an intent only after its keyed economy transfer has committed. */
  CompletableFuture<Void> clearPayout(TownPayout payout);

  CompletableFuture<Void> addClaim(Claim claim, Instant at);

  /** Creates the complete validated square in a single transaction. */
  CompletableFuture<Void> addClaims(
      com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPlan plan, Instant at, Town town);

  /** Adds a claim and records its owner's current Governor level in one transaction. */
  CompletableFuture<Void> addClaimAndSaveTown(Claim claim, Instant at, Town town);

  CompletableFuture<Void> removeClaim(ChunkPos chunk);

  /** Removes all of the specified holding's claims in one transaction. */
  CompletableFuture<Void> removeClaims(List<Claim> claims);

  /** Replaces a stored claim's flags and trusted players with {@code claim}'s. */
  CompletableFuture<Void> saveClaim(Claim claim);

  /** Replaces all claims in one transaction. */
  CompletableFuture<Void> saveClaims(List<Claim> claims);

  /** Stores a guest pass, replacing any pass the same guest held in that town. */
  CompletableFuture<Void> saveGuestPass(GuestPass pass);

  /** Deletes a guest's pass in a town. */
  CompletableFuture<Void> deleteGuestPass(UUID townId, UUID guest);

  /** Stores an alliance record, replacing any record of the same pair. */
  CompletableFuture<Void> saveAlliance(TownAlliance alliance);

  /** Deletes the alliance between two towns. */
  CompletableFuture<Void> deleteAlliance(UUID firstTown, UUID secondTown);
}
