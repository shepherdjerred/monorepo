package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/** The latest revision of each grant, including expiry and revocation for concurrency checks. */
public final class LandGrants {
  private final Map<LandReceipt.Key, LandReceipt> entries = new HashMap<>();

  void load(List<LandReceipt> grants) {
    entries.clear();
    grants.forEach(this::put);
  }

  void put(LandReceipt grant) {
    entries.put(grant.key(), grant);
  }

  void forget(UUID town) {
    entries.keySet().removeIf(k -> k.town().equals(town));
  }

  void forget(ChunkPos chunk) {
    entries.keySet().removeIf(k -> k.chunk().filter(chunk::equals).isPresent());
  }

  void forgetTrust(UUID town, UUID target) {
    entries
        .keySet()
        .removeIf(k -> k.town().equals(town) && k.target().equals(target) && k.chunk().isPresent());
  }

  public List<LandReceipt> of(UUID town) {
    return entries.values().stream().filter(r -> r.town().equals(town)).toList();
  }

  public Optional<LandReceipt> get(LandReceipt.Key key) {
    return Optional.ofNullable(entries.get(key));
  }

  boolean active(UUID town, UUID target, LandReceipt.Kind scope, Instant now) {
    var receipt = entries.get(new LandReceipt.Key(town, target, scope, Optional.empty()));
    return receipt != null && receipt.active(now);
  }

  // Legacy direct grants have no receipt and remain valid until their first recorded edit.
  Claim current(Claim claim, UUID target, Instant now) {
    if (!claim.trusted().contains(target)) return claim;
    var scope = claim.resident().isPresent() ? LandReceipt.Kind.HOME : LandReceipt.Kind.TRUST;
    var receipt =
        entries.get(new LandReceipt.Key(claim.townId(), target, scope, Optional.of(claim.chunk())));
    return receipt == null || receipt.active(now) ? claim : claim.withTrust(target, false);
  }

  LandReceipt next(Clocks clocks, UUID actor, LandReceipt.Key key, LandReceipt.Terms terms) {
    var random = clocks.random();
    var operation = new UUID(random.nextLong(), random.nextLong());
    return new LandReceipt(
        key,
        new LandReceipt.Version(
            operation, actor, clocks.time().instant(), get(key).map(LandReceipt::operation)),
        terms);
  }
}
