package com.shepherdjerred.thestorm.towns.domain.claiming;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.region.AdminRegion;
import com.shepherdjerred.thestorm.towns.domain.town.LandZone;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter;
import java.util.Optional;
import java.util.UUID;

/** A read-only view of the current claims and regions, which claim rules check against. */
public interface ClaimMap {

  Optional<Claim> claimAt(ChunkPos chunk);

  int claimCount(UUID townId);

  TownCharter charter(UUID townId);

  default LandZone zone(ChunkPos chunk) {
    return LandZone.OPEN;
  }

  /** Camps have a smaller exclusion zone. An ordinary map contains only towns. */
  default boolean camp(UUID townId) {
    return false;
  }

  /** Only chartered settlements have a fixed center. */
  default Optional<ChunkPos> core(UUID townId) {
    return Optional.empty();
  }

  /** The admin region overlapping any part of {@code chunk}, if one does. */
  Optional<AdminRegion> regionOverlapping(ChunkPos chunk);
}
