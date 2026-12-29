package com.shepherdjerred.thestorm.towns.app;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimLimits;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Actor;
import com.shepherdjerred.thestorm.towns.domain.protection.ProtectionEngine;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.MembershipPolicy;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import java.time.InstantSource;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.SplittableRandom;
import java.util.UUID;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

final class DepartureVisibilityTest {
  private final FakeTownsStore store = new FakeTownsStore();
  private final TownsState state = new TownsState(new RegionIndex(List.of()));
  private final ProtectionEngine engine = new ProtectionEngine(state, id -> false);
  private final List<UUID> changed = new java.util.ArrayList<>();
  private final TownEvents events =
      new TownEvents() {
        @Override
        public void landChanged(UUID id) {
          changed.add(id);
        }

        @Override
        public void removed(UUID id) {
          throw new AssertionError(id);
        }

        @Override
        public void reloaded() {}
      };
  private final Settling settling =
      new Settling(
          state,
          store,
          new Clocks(
              InstantSource.fixed(Fixtures.FOUNDED),
              new SplittableRandom(66),
              Runnable::run,
              failure -> {}),
          events);
  private final MembershipService membership =
      new MembershipService(
          settling,
          new MembershipPolicy(60, 30),
          new MembershipService.Hooks(
              id -> OptionalInt.empty(), ClaimLimits.flat(10), MembershipService.Departures.NONE));

  private boolean canBreak(UUID id) {
    return engine
        .decide(
            Actor.player(id),
            new Act(Action.BREAK, Subject.BLOCK),
            state.landAt(Fixtures.WORLD, 1, 64, 1))
        .isAllowed();
  }

  private void start(boolean kick) {
    var result =
        kick ? membership.kick(OWNER, new PlayerRef(MEMBER, "Member")) : membership.leave(MEMBER);
    assertThat(result.isOk()).isTrue();
    assertThat(settling.isPlayerBusy(MEMBER)).isTrue();
    assertThat(changed).isEmpty();
    assertThat(canBreak(OWNER)).isFalse();
    assertThat(canBreak(NOMAD)).isTrue();
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void theMayorsAccessDoesNotExpandUntilAHomeIsActuallyReleased(boolean kick) {
    var shared = Fixtures.claim(TOWN_A, 0, 0);
    var home = shared.withResident(Optional.of(MEMBER)).withTrust(NOMAD, true);
    store.seed(Fixtures.townA(), home);
    state.load(store.snapshot());
    start(kick);
    store.fail();
    assertThat(changed).isEmpty();
    assertThat(state.claimAt(home.chunk())).contains(home);
    assertThat(canBreak(OWNER)).isFalse();
    start(kick);
    store.succeed();
    assertThat(state.claimAt(home.chunk())).contains(shared);
    assertThat(store.snapshot().claims()).containsExactly(shared);
    assertThat(canBreak(OWNER)).isTrue();
    assertThat(canBreak(NOMAD)).isFalse();
    assertThat(changed).containsExactly(TOWN_A);
  }
}
