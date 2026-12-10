package com.shepherdjerred.thestorm.towns.domain.lock;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** A friend of a lock's owner may open it when the owner shares it with friends; never break it. */
final class LockFriendAccessTest {

  private static final BlockPos CHEST = new BlockPos("world", 0, 64, 0);
  private static final UUID ID = UUID.fromString("00000000-0000-4000-8000-0000000000cc");

  private final LockAccess.Towns noTowns =
      new LockAccess.Towns() {
        @Override
        public Optional<UUID> townIdOf(UUID player) {
          return Optional.empty();
        }

        @Override
        public boolean manages(UUID player, UUID townId) {
          return false;
        }
      };

  /** The owner and NOMAD are friends; nobody else is. */
  private final LockAccess access =
      new LockAccess(noTowns, (a, b) -> Set.of(a, b).equals(Set.of(OWNER, NOMAD)));

  private static Lock lock(boolean friends) {
    return Lock.of(ID, OWNER, Set.of(CHEST), Lock.Options.NONE.withFriends(friends));
  }

  @Test
  void aFriendOpensALockSharedWithFriendsWithFullMovementButCannotBreakOrUnlockIt() {
    var lock = lock(true);

    assertThat(access.open(lock, NOMAD, false, Optional.empty())).contains(LockAccess.Right.FRIEND);
    assertThat(access.movement(lock, NOMAD, false, Optional.empty()))
        .isEqualTo(LockAccess.Movement.FULL);
    assertThat(access.breaking(lock, NOMAD, false, Optional.empty())).isEmpty();
    assertThat(access.unlocking(lock, NOMAD, false, Optional.empty())).isEmpty();
  }

  @Test
  void aFriendIsKeptOutWhenTheOwnerDoesNotShareWithFriends() {
    var lock = lock(false);

    assertThat(access.open(lock, NOMAD, false, Optional.empty())).isEmpty();
    assertThat(access.movement(lock, NOMAD, false, Optional.empty()))
        .isEqualTo(LockAccess.Movement.NONE);
  }

  @Test
  void aStrangerStaysOutEvenWhenTheLockIsSharedWithFriends() {
    assertThat(access.open(lock(true), MEMBER, false, Optional.empty())).isEmpty();
  }

  @Test
  void whenNoFriendsAreKnownNobodyGainsAccess() {
    var withoutFriends = new LockAccess(noTowns);

    assertThat(withoutFriends.open(lock(true), NOMAD, false, Optional.empty())).isEmpty();
  }

  @Test
  void anExplicitTrustOutranksFriendship() {
    var managed = lock(true).withTrust(NOMAD, LockGrant.MANAGE);

    assertThat(access.open(managed, NOMAD, false, Optional.empty()))
        .contains(LockAccess.Right.TRUSTED);
    assertThat(access.breaking(managed, NOMAD, false, Optional.empty()))
        .contains(LockAccess.Right.TRUSTED);
  }

  @Test
  void theOwnerCanSwitchFriendSharingAndOnlyTheOwner() {
    var found = lock(true);
    var lock = Optional.of(found);

    assertThat(LockRules.shareWithFriends(OWNER, lock, false))
        .isEqualTo(Result.ok(found.withOptions(found.options().withFriends(false))));
    assertThat(LockRules.shareWithFriends(OWNER, lock, true))
        .isEqualTo(Result.err(List.of(new LockProblem.Unchanged("friend sharing", true))));
    assertThat(LockRules.shareWithFriends(NOMAD, lock, false))
        .isEqualTo(Result.err(List.of(new LockProblem.NotYourLock())));
  }
}
