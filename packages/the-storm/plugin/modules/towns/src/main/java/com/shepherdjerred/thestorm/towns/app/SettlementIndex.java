package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimMap;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.LandVerdict;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLookup;
import com.shepherdjerred.thestorm.towns.domain.town.ClaimTrust;
import com.shepherdjerred.thestorm.towns.domain.town.LandZone;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter;
import java.time.InstantSource;
import java.util.Optional;
import java.util.UUID;

/** Reads the current town policies and geography for claim rules on the main thread. */
abstract class SettlementIndex implements ClaimMap, TrustLookup {
  private ClaimTrust.Friends friends = ClaimTrust.Friends.NONE;
  private InstantSource clock = InstantSource.system();
  private final GuestBook guests = new GuestBook();

  public abstract Optional<UUID> townIdOf(UUID player);

  public GuestBook guests() {
    return guests;
  }

  public void attachFriends(ClaimTrust.Friends friends) {
    this.friends = friends;
  }

  public void attachClock(InstantSource clock) {
    this.clock = clock;
  }

  @Override
  public TrustLevel trustOf(UUID player, Claim claim, Act act) {
    return trustOf(player, claim, act, friends);
  }

  public TrustLevel trustOf(UUID player, Claim claim, Act act, ClaimTrust.Friends hypothetical) {
    return access(player, claim, act, hypothetical).level();
  }

  public LandVerdict access(UUID player, Claim claim, Act act) {
    return access(player, claim, act, friends);
  }

  @Override
  public boolean suspended(UUID player, Claim claim) {
    return land()
            .grants()
            .active(claim.townId(), player, LandReceipt.Kind.EMERGENCY, clock.instant())
        && townIdOf(player).filter(claim.townId()::equals).isEmpty();
  }

  public LandVerdict access(UUID player, Claim claim, Act act, ClaimTrust.Friends hypothetical) {
    var town =
        town(claim.townId())
            .orElseThrow(
                () -> new IllegalStateException("claim for unknown town " + claim.townId()));
    if (suspended(player, claim)) return LandVerdict.deny(LandVerdict.Gate.REVOKED);
    var now = clock.instant();
    var current = land().grants().current(claim, player, now);
    var request = new ClaimTrust.Request(town, current, player, act);
    return ClaimTrust.withFriends(hypothetical)
        .evaluate(request, charter(town.id()), guests.sources(request, this, now));
  }

  private final LandRegistry land = new LandRegistry();

  public abstract Optional<Town> town(UUID townId);

  public LandRegistry land() {
    return land;
  }

  @Override
  public boolean camp(UUID townId) {
    return town(townId).orElseThrow().isCamp();
  }

  @Override
  public Optional<ChunkPos> core(UUID townId) {
    return land.core(townId);
  }

  @Override
  public TownCharter charter(UUID town) {
    return land.charter(town);
  }

  @Override
  public LandZone zone(ChunkPos chunk) {
    return land.zone(chunk);
  }
}
