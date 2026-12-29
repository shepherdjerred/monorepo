package com.shepherdjerred.thestorm.towns.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.FriendAccess.Area;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Basis;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Capability;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Effect;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlags;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockGrant;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class FriendImpactTest {
  private final UUID zara = UUID.randomUUID();
  private final UUID frog = UUID.randomUUID();
  private final UUID mayor = UUID.randomUUID();
  private final UUID id = UUID.randomUUID();
  private final TownsState state = new TownsState(new RegionIndex(List.of()));
  private final LockBook locks = new LockBook();
  private final FriendImpact impact =
      new FriendImpact(
          state,
          locks,
          new FriendImpact.Membership((a, b) -> false, (player, lock) -> false),
          InstantSource.fixed(Instant.EPOCH));

  @Test
  void birchBaySeparatesZarasHomeFromSharedLandOtherHomesAndPrivateLocks() {
    state.addTown(
        Town.found(id, "BirchBay", Instant.EPOCH, mayor).withMember(zara, TownRole.MEMBER));
    state.addClaim(claim(1).withResident(Optional.of(zara)));
    state.addClaim(claim(2));
    state.addClaim(claim(3).withResident(Optional.of(mayor)));
    var chest = lock(4).withBlock(new BlockPos("world", 5, 70, 1));
    locks.put(chest);
    locks.put(lock(6).onlyMe());
    locks.put(lock(7).withTrust(frog, LockGrant.USE));
    var effects = impact.project(zara, frog).effects();
    assertThat(effects)
        .filteredOn(e -> e.basis() == Basis.FRIEND && e.scope().area() == Area.HOME)
        .extracting(Effect::capability)
        .containsExactlyInAnyOrder(
            Capability.BUILD, Capability.BREAK, Capability.USE_STORAGE, Capability.USE_CONTROLS);
    assertThat(effects)
        .filteredOn(e -> e.basis() == Basis.FRIEND && e.scope().area() == Area.TOWN)
        .extracting(Effect::capability)
        .containsExactly(Capability.PLACE_AND_RECOVER);
    assertThat(effects)
        .filteredOn(e -> e.scope().area() == Area.LOCK)
        .extracting(Effect::basis)
        .containsExactlyInAnyOrder(Basis.FRIEND, Basis.PROTECTED, Basis.INVITATION);
    assertThat(effects).noneMatch(e -> e.position().x() == 3);
    assertThat(impact.project(frog, zara).effects()).isEmpty();
    var before = impact.project(zara, frog).fingerprint(false);
    locks.remove(chest.id());
    locks.put(lock(4));
    assertThat(impact.project(zara, frog).fingerprint(false)).isNotEqualTo(before);
  }

  @Test
  void outsideBuildersBanAndCampOwnerUseTheRealPolicy() {
    state.addTown(Town.found(id, "BirchBay", Instant.EPOCH, zara));
    state.addClaim(claim(1).withResident(Optional.of(zara)));
    state
        .land()
        .apply(new LandEdit.Settings(id, state.charter(id), TownCharter.Preset.PLANNED.charter()));
    assertThat(impact.project(zara, frog).effects())
        .isNotEmpty()
        .allMatch(e -> e.basis() == Basis.OUTSIDE_BUILDERS);
    state.removeTown(id);
    state.addTown(Town.camp(id, "Zara", Instant.EPOCH, zara));
    state.addClaim(claim(2));
    assertThat(impact.project(zara, frog).effects())
        .anyMatch(e ->
            e.scope().area() == Area.CAMP
                && e.capability() == Capability.BREAK
                && e.basis() == Basis.FRIEND);
  }

  private Claim claim(int x) {
    return new Claim(new ChunkPos("world", x, 0), id, ClaimFlags.none());
  }

  private Lock lock(int x) {
    return Lock.of(
        UUID.randomUUID(),
        zara,
        Set.of(new BlockPos("world", x, 70, 1)),
        Lock.Options.TOWN_AND_FRIENDS);
  }
}
