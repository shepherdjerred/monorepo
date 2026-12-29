package com.shepherdjerred.thestorm.towns.domain.lock;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OTHER_TOWN_OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_B;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlags;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * Pure domain tests for {@link LockAccess#blocked} (townmate unlocked ends and pre-existing
 * unplaced non-lockables on claims) and {@link LockAccess#controlsRefusal}.
 */
final class LockAccessTest {

  private static final UUID LOCK_ID = UUID.fromString("00000000-0000-4000-8000-0000000000ab");
  private static final BlockPos SPOT = new BlockPos("world", 0, 64, 0);
  private static final ChunkPos CHUNK = new ChunkPos("world", 0, 0);

  private static Lock machine(UUID owner, Lock.Options options) {
    return Lock.of(LOCK_ID, owner, Set.of(SPOT), options);
  }

  @Test
  void townmateUnlockedEndFeedsTownSharedLockButOutsiderIsRefused() {
    var shared = LockAccess.TransferEnd.lockedSharedWith(OWNER, TOWN_A);
    var mateInTown = LockAccess.TransferEnd.placedBy(MEMBER, Optional.of(TOWN_A));
    var otherTownPlacer = LockAccess.TransferEnd.placedBy(OTHER_TOWN_OWNER, Optional.of(TOWN_B));
    var nomadPlacer = LockAccess.TransferEnd.placedBy(NOMAD, Optional.empty());

    assertThat(LockAccess.blocked(List.of(shared, mateInTown))).isEmpty();
    assertThat(LockAccess.blocked(List.of(mateInTown, shared))).isEmpty();
    assertThat(LockAccess.blocked(List.of(shared, otherTownPlacer)))
        .contains(LockAccess.TransferRefusal.OTHER_PLACER);
    assertThat(LockAccess.blocked(List.of(shared, nomadPlacer)))
        .contains(LockAccess.TransferRefusal.OTHER_PLACER);
  }

  @Test
  void townmateUnlockedEndCannotFeedUnsharedOrMixedLocks() {
    var privateLock = LockAccess.TransferEnd.locked(OWNER);
    var sharedLock = LockAccess.TransferEnd.lockedSharedWith(OWNER, TOWN_A);
    var mateInTown = LockAccess.TransferEnd.placedBy(MEMBER, Optional.of(TOWN_A));

    assertThat(LockAccess.blocked(List.of(privateLock, mateInTown)))
        .contains(LockAccess.TransferRefusal.OTHER_PLACER);
    assertThat(LockAccess.blocked(List.of(sharedLock, privateLock, mateInTown)))
        .contains(LockAccess.TransferRefusal.OTHER_PLACER);
  }

  @Test
  void unplacedNonLockableOnSharedClaimAllowsMatchingTownSharedLock() {
    var shared = LockAccess.TransferEnd.lockedSharedWith(OWNER, TOWN_A);
    var matesShared = LockAccess.TransferEnd.lockedSharedWith(MEMBER, TOWN_A);
    var sameTown = LockAccess.TransferEnd.unplacedNonLockable(TOWN_A);
    var otherTown = LockAccess.TransferEnd.unplacedNonLockable(TOWN_B);

    assertThat(LockAccess.blocked(List.of(shared, sameTown))).isEmpty();
    assertThat(LockAccess.blocked(List.of(shared, matesShared, sameTown))).isEmpty();
    assertThat(LockAccess.blocked(List.of(shared, otherTown)))
        .contains(LockAccess.TransferRefusal.NO_PLACER);
  }

  @Test
  void unplacedNonLockableOnOwnClaimAllowsSingleOwnerPrivateLockOnSameClaim() {
    var ownClaimPrivate =
        LockAccess.TransferEnd.locked(OWNER, Optional.empty(), Optional.of(TOWN_A));
    var wildPrivate = LockAccess.TransferEnd.locked(OWNER);
    var otherTownPrivate =
        LockAccess.TransferEnd.locked(OWNER, Optional.empty(), Optional.of(TOWN_B));
    var sameTown = LockAccess.TransferEnd.unplacedNonLockable(TOWN_A);

    assertThat(LockAccess.blocked(List.of(ownClaimPrivate, sameTown))).isEmpty();
    assertThat(LockAccess.blocked(List.of(wildPrivate, sameTown)))
        .contains(LockAccess.TransferRefusal.NO_PLACER);
    assertThat(LockAccess.blocked(List.of(otherTownPrivate, sameTown)))
        .contains(LockAccess.TransferRefusal.NO_PLACER);
  }

  @Test
  void unplacedNonLockableOnPersonalChunkAllowsOnlyThatResident() {
    var residentLock = LockAccess.TransferEnd.locked(MEMBER, Optional.empty(), Optional.of(TOWN_A));
    var ownerShared =
        LockAccess.TransferEnd.locked(OWNER, Optional.of(TOWN_A), Optional.of(TOWN_A));
    var personal = LockAccess.TransferEnd.unplacedNonLockable(TOWN_A, Optional.of(MEMBER));

    assertThat(LockAccess.blocked(List.of(residentLock, personal))).isEmpty();
    assertThat(LockAccess.blocked(List.of(ownerShared, personal)))
        .contains(LockAccess.TransferRefusal.NO_PLACER);
  }

  @Test
  void unplacedWithoutClaimContextIsRefusedAndTakesPrecedenceOverOtherPlacer() {
    var shared = LockAccess.TransferEnd.lockedSharedWith(OWNER, TOWN_A);
    var unplaced = LockAccess.TransferEnd.unplaced();
    var outsider = LockAccess.TransferEnd.placedBy(NOMAD, Optional.empty());

    assertThat(LockAccess.blocked(List.of(shared, unplaced)))
        .contains(LockAccess.TransferRefusal.NO_PLACER);
    assertThat(LockAccess.blocked(List.of(shared, outsider, unplaced)))
        .contains(LockAccess.TransferRefusal.NO_PLACER);
  }

  @Test
  void controlsRefusalDistinguishesPublicSwitchesPublicBuildAndWiderAccess() {
    var town = Fixtures.townA();
    var shared =
        machine(OWNER, Lock.Options.TOWN_SHARED)
            .withSharing(LockSharing.DEFAULT.town(Optional.of(TOWN_A), false));
    var unshared = machine(OWNER, Lock.Options.NONE);
    var publicSwitches = new Claim(CHUNK, TOWN_A, ClaimFlags.of(ClaimFlag.PUBLIC_SWITCHES));
    var publicBuild = new Claim(CHUNK, TOWN_A, ClaimFlags.of(ClaimFlag.PUBLIC_BUILD));
    var friends = new Claim(CHUNK, TOWN_A, ClaimFlags.of(ClaimFlag.FRIENDS));
    var trusted = new Claim(CHUNK, TOWN_A, ClaimFlags.none(), Set.of(NOMAD));
    var plain = new Claim(CHUNK, TOWN_A, ClaimFlags.none());

    assertThat(LockAccess.controlsRefusal(shared, publicSwitches, town))
        .contains(LockAccess.RedstoneRefusal.PUBLIC_SWITCHES);
    assertThat(LockAccess.controlsRefusal(shared, publicBuild, town))
        .contains(LockAccess.RedstoneRefusal.PUBLIC_BUILD);
    assertThat(LockAccess.controlsRefusal(shared, friends, town))
        .contains(LockAccess.RedstoneRefusal.CLAIM_ACCESS_WIDER);
    assertThat(LockAccess.controlsRefusal(shared, trusted, town))
        .contains(LockAccess.RedstoneRefusal.CLAIM_ACCESS_WIDER);
    assertThat(LockAccess.controlsRefusal(unshared, plain, town))
        .contains(LockAccess.RedstoneRefusal.CLAIM_ACCESS_WIDER);
    assertThat(LockAccess.controlsRefusal(shared, plain, town)).isEmpty();
  }
}
