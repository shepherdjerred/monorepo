package com.shepherdjerred.thestorm.towns.domain.claiming;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.region.AdminRegion;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/** Fixture for towns that reserve expansion for their leaders. */
record LeaderClaims(Map<ChunkPos, Claim> claims, RegionIndex regions) implements ClaimMap {
  @Override
  public TownCharter charter(UUID townId) {
    return TownCharter.Preset.STANDARD.charter().with(TownCharter.Rule.EXPANSION, false);
  }

  @Override
  public Optional<Claim> claimAt(ChunkPos chunk) {
    return Optional.ofNullable(claims.get(chunk));
  }

  @Override
  public int claimCount(UUID townId) {
    return (int) claims.values().stream().filter(c -> c.townId().equals(townId)).count();
  }

  @Override
  public Optional<AdminRegion> regionOverlapping(ChunkPos chunk) {
    return regions.overlapping(chunk);
  }
}
