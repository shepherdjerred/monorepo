package com.shepherdjerred.thestorm.towns.app;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.ASSISTANT;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OTHER_TOWN_OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_B;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.claim;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.claiming.AutoClaim;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimAllowance;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPolicy;
import com.shepherdjerred.thestorm.towns.domain.claiming.Claiming;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.ProtectionEngine;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.GuestPass;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.TownProblem;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.Set;
import java.util.SplittableRandom;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Guest passes and town alliances against the fake store, on a fixed clock. */
final class GuestAndAllianceTest {

  private static final Instant NOW = Instant.parse("2026-09-25T12:00:00Z");
  private static final PlayerRef NOMAD_REF = new PlayerRef(NOMAD, "Nomad");

  private final FakeTownsStore store = new FakeTownsStore();
  private final TownsState state = new TownsState(new RegionIndex(List.of()));
  private final List<Throwable> reloadFailures = new ArrayList<>();
  private final Settling settling =
      new Settling(
          state,
          store,
          new Clocks(
              InstantSource.fixed(NOW),
              new SplittableRandom(1),
              Runnable::run,
              reloadFailures::add),
          TownEvents.NONE);
  private final TownService service =
      new TownService(
          settling,
          new Claiming(
              new ClaimPolicy(
                  Set.of(Fixtures.WORLD),
                  2,
                  new ClaimAllowance(10, List.of(1, 2, 3, 4, 5)),
                  Set.of(),
                  new AutoClaim(8))),
          player -> OptionalInt.empty());

  private Claim claimA;

  @BeforeEach
  void load() {
    claimA = claim(TOWN_A, 0, 0);
    store.seed(Fixtures.townA(), claimA);
    store.seed(Fixtures.townB(), claim(TOWN_B, 20, 20));
    state.attachClock(InstantSource.fixed(NOW));
    state.load(store.snapshot());
  }

  private static Act act(Action action) {
    return new Act(action, Subject.BLOCK);
  }

  @Test
  void aGuestPassLetsANamedPlayerBuildButNotBreakOrOpen() {
    // A plain member may not hand passes out.
    assertThat(service.guests().grantGuest(MEMBER, NOMAD_REF, Duration.ofHours(2)))
        .isInstanceOf(Result.Err.class);

    var granted = service.guests().grantGuest(OWNER, NOMAD_REF, Duration.ofHours(2));
    assertThat(granted).isInstanceOf(Result.Ok.class);
    // The pass expands what Nomad may do, so it lands only once saved.
    assertThat(state.guests().isGuest(NOMAD, TOWN_A, NOW)).isFalse();
    store.succeedAll();
    assertThat(state.guests().isGuest(NOMAD, TOWN_A, NOW)).isTrue();
    assertThat(state.trustOf(NOMAD, claimA, act(Action.BUILD))).isEqualTo(TrustLevel.GUEST);

    var engine = new ProtectionEngine(state, player -> false);
    var land = new com.shepherdjerred.thestorm.towns.domain.land.Land.TownLand(claimA);
    var nomad = new com.shepherdjerred.thestorm.towns.domain.protection.Actor(NOMAD, false);
    assertThat(engine.decide(nomad, act(Action.BUILD), land).isAllowed()).isTrue();
    assertThat(engine.decide(nomad, act(Action.INTERACT), land).isAllowed()).isTrue();
    assertThat(engine.decide(nomad, act(Action.BREAK), land).isAllowed()).isFalse();
    assertThat(engine.decide(nomad, act(Action.OPEN_CONTAINER), land).isAllowed()).isFalse();

    // Revoking takes effect at once.
    assertThat(service.guests().revokeGuest(OWNER, NOMAD_REF)).isInstanceOf(Result.Ok.class);
    assertThat(state.guests().isGuest(NOMAD, TOWN_A, NOW)).isFalse();
    store.succeedAll();
    assertThat(store.snapshot().guestPasses()).isEmpty();
  }

  @Test
  void expiredPassesAndResidentChunksGiveNoGuestRights() {
    state.guests().putGuestPass(new GuestPass(TOWN_A, NOMAD, OWNER, NOW.minusSeconds(1)));
    assertThat(state.trustOf(NOMAD, claimA, act(Action.BUILD))).isEqualTo(TrustLevel.OUTSIDER);

    state.guests().putGuestPass(new GuestPass(TOWN_A, NOMAD, OWNER, NOW.plus(Duration.ofHours(1))));
    var residentClaim =
        new Claim(claimA.chunk(), TOWN_A, claimA.flags(), Set.of(), Optional.of(MEMBER));
    assertThat(state.trustOf(NOMAD, residentClaim, act(Action.BUILD)))
        .isEqualTo(TrustLevel.OUTSIDER);
    assertThat(state.trustOf(NOMAD, claimA, act(Action.BUILD))).isEqualTo(TrustLevel.GUEST);
  }

  @Test
  void anAcceptedAllianceGivesBothTownsGuestRights() {
    var requested = service.guests().requestAlliance(OTHER_TOWN_OWNER, "Aegis");
    assertThat(requested).isInstanceOf(Result.Ok.class);
    store.succeedAll();
    // Pending alone gives nobody rights.
    assertThat(state.trustOf(OTHER_TOWN_OWNER, claimA, act(Action.BUILD)))
        .isEqualTo(TrustLevel.OUTSIDER);

    // Only Aegis's owner may accept.
    assertThat(service.guests().acceptAlliance(ASSISTANT, "Bastion"))
        .isInstanceOf(Result.Err.class);
    assertThat(service.guests().acceptAlliance(OWNER, "Bastion")).isInstanceOf(Result.Ok.class);
    store.succeedAll();
    assertThat(state.guests().allied(TOWN_A, TOWN_B)).isTrue();
    assertThat(state.trustOf(OTHER_TOWN_OWNER, claimA, act(Action.BUILD)))
        .isEqualTo(TrustLevel.GUEST);
    assertThat(state.trustOf(MEMBER, claim(TOWN_B, 20, 20), act(Action.BUILD)))
        .isEqualTo(TrustLevel.GUEST);

    // Either owner can end it, at once.
    assertThat(service.guests().endAlliance(OWNER, "Bastion")).isInstanceOf(Result.Ok.class);
    assertThat(state.guests().allied(TOWN_A, TOWN_B)).isFalse();
    store.succeedAll();
    assertThat(store.snapshot().alliances()).isEmpty();
    assertThat(service.guests().endAlliance(OWNER, "Bastion")).isInstanceOf(Result.Err.class);
  }

  @Test
  void onlyTheAskedTownCanDeclineAPendingRequest() {
    service.guests().requestAlliance(OTHER_TOWN_OWNER, "Aegis");
    store.succeedAll();

    assertThat(service.guests().declineAlliance(OTHER_TOWN_OWNER, "Aegis"))
        .as("the asker")
        .isInstanceOf(Result.Err.class);
    assertThat(service.guests().declineAlliance(OWNER, "Bastion")).isInstanceOf(Result.Ok.class);
    store.succeedAll();
    assertThat(state.guests().allianceBetween(TOWN_A, TOWN_B)).isEmpty();

    service.guests().requestAlliance(OTHER_TOWN_OWNER, "Aegis");
    store.succeedAll();
    service.guests().acceptAlliance(OWNER, "Bastion");
    store.succeedAll();
    assertThat(service.guests().declineAlliance(OWNER, "Bastion"))
        .as("already active")
        .isInstanceOf(Result.Err.class);
  }

  @Test
  void neitherOwnerCanChangeAnAllianceWhileTheOthersChangeIsSaving() {
    service.guests().requestAlliance(OTHER_TOWN_OWNER, "Aegis");
    store.succeedAll();

    service.guests().acceptAlliance(OWNER, "Bastion");
    assertThat(service.guests().endAlliance(OTHER_TOWN_OWNER, "Aegis"))
        .isEqualTo(Result.err(List.of(new TownProblem.Busy())));
    store.succeedAll();
    assertThat(state.guests().allied(TOWN_A, TOWN_B)).isTrue();

    assertThat(service.guests().endAlliance(OTHER_TOWN_OWNER, "Aegis"))
        .isInstanceOf(Result.Ok.class);
    store.succeedAll();
    assertThat(state.guests().allied(TOWN_A, TOWN_B)).isFalse();
    assertThat(settling.isSettling()).isFalse();
  }

  @Test
  void allianceProblemsAreExplained() {
    assertThat(service.guests().requestAlliance(OWNER, "Aegis")).isInstanceOf(Result.Err.class);
    assertThat(service.guests().requestAlliance(OWNER, "Nowhere")).isInstanceOf(Result.Err.class);
    assertThat(service.guests().requestAlliance(ASSISTANT, "Bastion"))
        .isInstanceOf(Result.Err.class);
    assertThat(service.guests().acceptAlliance(OWNER, "Bastion")).isInstanceOf(Result.Err.class);
  }
}
