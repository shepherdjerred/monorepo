package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.town.GuestPass;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownAlliance;
import java.time.Instant;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Keeps saved towns and claims. Each write waits until the test completes it: success applies it to
 * what is saved, failure leaves that untouched. Reloads complete at once unless held.
 */
final class FakeTownsStore extends DeferredTownWrites implements TownsStore {

  private final Map<String, GuestPass> passes = new LinkedHashMap<>();
  private final Map<String, TownAlliance> alliances = new LinkedHashMap<>();
  private final Map<UUID, Town> towns = new LinkedHashMap<>();
  private final Map<ChunkPos, Claim> claims = new LinkedHashMap<>();
  private final Map<UUID, TownPayout> payouts = new LinkedHashMap<>();
  private final Map<UUID, String> notices = new LinkedHashMap<>();

  void seed(Town town, Claim... held) {
    towns.put(town.id(), town);
    for (var claim : held) {
      claims.put(claim.chunk(), claim);
    }
  }

  @Override
  TownsSnapshot snapshot() {
    return new TownsSnapshot(
        List.copyOf(towns.values()),
        List.copyOf(claims.values()),
        List.copyOf(passes.values()),
        List.copyOf(alliances.values()));
  }

  @Override
  public CompletableFuture<Void> createTown(Town town) {
    return record(() -> towns.put(town.id(), town));
  }

  @Override
  public CompletableFuture<Void> saveTown(Town town) {
    return record(() -> towns.put(town.id(), town));
  }

  @Override
  public CompletableFuture<Set<UUID>> saveDeparture(Town town, UUID departed) {
    return record(
            () -> {
              towns.put(town.id(), town);
              claims.replaceAll((chunk, claim) -> {
                if (!claim.townId().equals(town.id())) {
                  return claim;
                }
                var next = claim.withTrust(departed, false);
                return next.resident().filter(departed::equals).isPresent()
                    ? next.withResident(Optional.empty())
                    : next;
              });
            })
        .thenApply(done -> Set.of());
  }

  @Override
  public CompletableFuture<Void> deleteTown(TownPayout payout) {
    return record(() -> {
      towns.remove(payout.townId());
      payouts.put(payout.townId(), payout);
      var remaining = new HashMap<>(claims);
      remaining.values().removeIf(claim -> claim.townId().equals(payout.townId()));
      claims.clear();
      claims.putAll(remaining);
    });
  }

  @Override
  public CompletableFuture<Void> deleteCamp(UUID townId, Map<UUID, String> messages) {
    return record(() -> {
      towns.remove(townId);
      var remaining = new HashMap<>(claims);
      remaining.values().removeIf(claim -> claim.townId().equals(townId));
      claims.clear();
      claims.putAll(remaining);
      notices.putAll(messages);
    });
  }

  @Override
  public CompletableFuture<Optional<String>> notice(UUID player) {
    return CompletableFuture.completedFuture(Optional.ofNullable(notices.get(player)));
  }

  @Override
  public CompletableFuture<Void> clearNotice(UUID player) {
    return record(() -> notices.remove(player));
  }

  @Override
  public CompletableFuture<List<TownPayout>> pendingPayouts() {
    return CompletableFuture.completedFuture(List.copyOf(payouts.values()));
  }

  @Override
  public CompletableFuture<Void> clearPayout(TownPayout payout) {
    return record(() -> payouts.remove(payout.townId()));
  }

  @Override
  public CompletableFuture<Void> addClaims(
      com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPlan plan, Instant at, Town town) {
    return record(() -> {
      plan.additions().forEach(claim -> claims.put(claim.chunk(), claim));
      towns.put(town.id(), town);
    });
  }

  @Override
  public CompletableFuture<Void> editLand(
      com.shepherdjerred.thestorm.towns.domain.town.LandEdit edit) {
    return record(() -> {});
  }

  private final Map<UUID, LandReceipt> receipts = new HashMap<>();

  @Override
  public CompletableFuture<Void> saveAccess(LandReceipt receipt, Optional<Claim> claim) {
    return record(() -> {
      receipts.put(receipt.operation(), receipt);
      claim.ifPresent(c -> claims.put(c.chunk(), c));
      if (receipt.scope() == LandReceipt.Kind.VISITOR) {
        String key = receipt.town() + ":" + receipt.target();
        if (receipt.revoked()) passes.remove(key);
        else
          passes.put(
              key,
              new GuestPass(
                  receipt.town(),
                  receipt.target(),
                  receipt.actor(),
                  receipt.expires().orElseThrow()));
      }
    });
  }

  @Override
  public CompletableFuture<Optional<LandReceipt>> landReceipt(UUID operation) {
    return CompletableFuture.completedFuture(Optional.ofNullable(receipts.get(operation)));
  }

  @Override
  public CompletableFuture<Void> addClaim(Claim claim, Instant at) {
    return record(() -> claims.put(claim.chunk(), claim));
  }

  @Override
  public CompletableFuture<Void> addClaimAndSaveTown(Claim claim, Instant at, Town town) {
    return record(() -> {
      claims.put(claim.chunk(), claim);
      towns.put(town.id(), town);
    });
  }

  @Override
  public CompletableFuture<Void> removeClaim(ChunkPos chunk) {
    return record(() -> claims.remove(chunk));
  }

  @Override
  public CompletableFuture<Void> removeClaims(List<Claim> removed) {
    return record(() -> removed.forEach(claim -> claims.remove(claim.chunk())));
  }

  @Override
  public CompletableFuture<Void> saveClaim(Claim claim) {
    return record(() -> claims.put(claim.chunk(), claim));
  }

  @Override
  public CompletableFuture<Void> saveClaims(List<Claim> updated) {
    return record(() -> updated.forEach(claim -> claims.put(claim.chunk(), claim)));
  }

  @Override
  public CompletableFuture<Void> saveGuestPass(GuestPass pass) {
    return record(() -> passes.put(pass.townId() + ":" + pass.guest(), pass));
  }

  @Override
  public CompletableFuture<Void> deleteGuestPass(UUID townId, UUID guest) {
    return record(() -> passes.remove(townId + ":" + guest));
  }

  @Override
  public CompletableFuture<Void> saveAlliance(TownAlliance alliance) {
    return record(() -> alliances.put(alliance.key(), alliance));
  }

  @Override
  public CompletableFuture<Void> deleteAlliance(UUID firstTown, UUID secondTown) {
    return record(() ->
        alliances.remove(
            TownAlliance.between(firstTown, secondTown, firstTown, TownAlliance.Status.PENDING)
                .key()));
  }
}
