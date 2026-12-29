package com.shepherdjerred.thestorm.towns.domain.lock;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OTHER_TOWN_OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_B;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlags;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class LockSharingTest {
  private static final UUID NEW_ID = UUID.randomUUID();
  private static final BlockPos LEFT = new BlockPos("world", 0, 64, 0);
  private final Map<UUID, UUID> members =
      new HashMap<>(Map.of(OWNER, TOWN_A, MEMBER, TOWN_A, OTHER_TOWN_OWNER, TOWN_B));
  private final LockAccess.Towns towns =
      new LockAccess.Towns() {
        @Override
        public Optional<UUID> townIdOf(UUID player) {
          return Optional.ofNullable(members.get(player));
        }

        @Override
        public boolean manages(UUID player, UUID town) {
          return player.equals(OTHER_TOWN_OWNER) && town.equals(TOWN_B);
        }
      };

  private LockAccess access() {
    return new LockAccess(towns);
  }

  @Test
  void implicitRedstoneRequiresFriendCoverageEvenWithoutLegacyFlags() {
    var solo = Town.found(TOWN_A, "Aegis", Instant.EPOCH, OWNER);
    var camp = Town.camp(TOWN_A, "Aegis", Instant.EPOCH, OWNER);
    var shared = new Claim(LEFT.chunk(), TOWN_A, ClaimFlags.none());
    var home = shared.withResident(Optional.of(OWNER));
    var machine = Lock.of(NEW_ID, OWNER, Set.of(LEFT), Lock.Options.NONE);
    var openToFriends = machine.withOptions(machine.options().withFriends(true));
    assertThat(LockAccess.controlsOpenTo(machine, home, solo)).isFalse();
    assertThat(LockAccess.controlsOpenTo(machine, shared, camp)).isFalse();
    assertThat(LockAccess.controlsOpenTo(openToFriends, home, solo)).isTrue();
    assertThat(LockAccess.controlsOpenTo(openToFriends, shared, camp)).isTrue();
    assertThat(LockAccess.controlsOpenTo(machine, home.withFlag(ClaimFlag.FRIENDS, false), solo))
        .isTrue();
    assertThat(LockAccess.controlsOpenTo(machine.onlyMe(), shared, solo)).isFalse();
  }

  @Test
  void townSharingOnlyOpensAndLandManagerCannotTakeOutsidersLock() {
    var access = access();
    var shared =
        Lock.of(NEW_ID, OWNER, Set.of(LEFT), Lock.Options.NONE)
            .withOptions(new Lock.Options(true, false))
            .withSharing(LockSharing.DEFAULT.town(Optional.of(TOWN_A), false));
    assertThat(access.open(shared, MEMBER, false, Optional.empty()))
        .contains(LockAccess.Right.TOWN);
    assertThat(access.breaking(shared, MEMBER, false, Optional.empty())).isEmpty();
    assertThat(access.unlocking(shared, MEMBER, false, Optional.empty())).isEmpty();

    assertThat(access.open(shared, OTHER_TOWN_OWNER, false, Optional.of(TOWN_B))).isEmpty();
    assertThat(access.breaking(shared, OTHER_TOWN_OWNER, false, Optional.of(TOWN_B))).isEmpty();
    assertThat(access.unlocking(shared, OTHER_TOWN_OWNER, false, Optional.of(TOWN_B))).isEmpty();
    assertThat(access.unlocking(shared, OTHER_TOWN_OWNER, false, Optional.of(TOWN_A))).isEmpty();
  }

  @Test
  void originalSettlementStaysBoundAndNoNewTownInheritsLocks() {
    var access = access();
    var lock =
        Lock.of(NEW_ID, OWNER, Set.of(LEFT), Lock.Options.TOWN_SHARED)
            .withSharing(LockSharing.DEFAULT.town(Optional.of(TOWN_A), true))
            .withTrust(NOMAD, LockGrant.USE);
    assertThat(access.breaking(lock, MEMBER, false, Optional.of(TOWN_A)))
        .contains(LockAccess.Right.TOWN);
    assertThat(access.breaking(lock, MEMBER, false, Optional.empty())).isEmpty();
    members.remove(OWNER);
    assertThat(access.open(lock, MEMBER, false, Optional.of(TOWN_A))).isEmpty();
    assertThat(access.open(lock, NOMAD, false, Optional.of(TOWN_A)))
        .contains(LockAccess.Right.TRUSTED);
    members.put(OWNER, TOWN_B);
    assertThat(access.open(lock, OTHER_TOWN_OWNER, false, Optional.of(TOWN_A))).isEmpty();
    assertThat(access.open(lock, OTHER_TOWN_OWNER, true, Optional.of(TOWN_A)))
        .contains(LockAccess.Right.BYPASS);
  }

  @Test
  void onlyAnExplicitOwnerShareCanSwitchAnExistingTownGrantAndItNeverCarriesMovement() {
    var lock = Lock.of(NEW_ID, OWNER, Set.of(LEFT), Lock.Options.TOWN_SHARED);
    var former = lock.withSharing(LockSharing.DEFAULT.town(Optional.of(TOWN_A), true));
    var target = Optional.of(TOWN_B);
    var expected = lock.withSharing(LockSharing.DEFAULT.town(target, false));
    for (var prior : Set.of(lock, former)) {
      assertThat(LockRules.shareWithTown(MEMBER, Optional.of(prior), true, target).isOk())
          .isFalse();
      var result = LockRules.shareWithTown(OWNER, Optional.of(prior), true, target);
      assertThat(result).isEqualTo(Result.ok(expected));
    }
    assertThat(LockRules.shareWithTown(OWNER, Optional.of(expected), true, target).isOk())
        .isFalse();
  }

  @Test
  void expiryRemovesOnlyItsOwnRightAndOnlyMeReallyClearsTheList() {
    var lock =
        Lock.of(NEW_ID, OWNER, Set.of(LEFT), Lock.Options.TOWN_AND_FRIENDS)
            .withTrust(NOMAD, LockGrant.MANAGE, Optional.of(Instant.EPOCH));
    var access = new LockAccess(towns, (a, b) -> true, InstantSource.fixed(Instant.EPOCH));
    assertThat(access.open(lock, NOMAD, false, Optional.empty())).contains(LockAccess.Right.FRIEND);
    assertThat(access.breaking(lock, NOMAD, false, Optional.empty())).isEmpty();
    var closed = lock.onlyMe();
    assertThat(closed.trusted()).isEmpty();
    assertThat(closed.sharing().expiries()).isEmpty();
    assertThat(access.open(closed, NOMAD, false, Optional.empty())).isEmpty();
    assertThat(access.breaking(closed, NOMAD, false, Optional.empty())).isEmpty();
    assertThat(access.open(closed, OWNER, false, Optional.empty()))
        .contains(LockAccess.Right.OWNER);
  }
}
