package com.shepherdjerred.thestorm.towns.app;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.ASSISTANT;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.FOUNDED;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OTHER_TOWN_OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_B;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.claim;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.claimPolicy;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.townA;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.townB;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.claiming.Claiming;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit;
import com.shepherdjerred.thestorm.towns.domain.town.TownAlliance;
import com.shepherdjerred.thestorm.towns.domain.town.TownProblem;
import java.time.InstantSource;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.SplittableRandom;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

final class NationServiceTest {
  private final FakeTownsStore store = new FakeTownsStore();
  private final TownsState state = new TownsState(new RegionIndex(List.of()));
  private final TownService towns =
      new TownService(
          new Settling(
              state,
              store,
              new Clocks(
                  InstantSource.fixed(FOUNDED),
                  new SplittableRandom(19),
                  Runnable::run,
                  error -> {
                    throw new AssertionError(error);
                  }),
              TownEvents.NONE),
          new Claiming(claimPolicy()),
          _ -> OptionalInt.empty());
  private final NationService nations = new NationService(towns);
  private final NationBook book = state.land().nations();

  @BeforeEach
  void setup() {
    store.seed(townA().withGovernorLevel(3), claim(TOWN_A, 0, 0));
    store.seed(townB(), claim(TOWN_B, 40, 0));
    state.load(store.snapshot());
  }

  private LandEdit.Diplomacy plan(UUID actor, LandEdit.Action action, String argument) {
    return nations
        .preview(actor, action, argument)
        .fold(
            value -> value,
            problem -> {
              throw new AssertionError(problem);
            });
  }

  private void commit(UUID actor, LandEdit.Action action, String argument) {
    var edit = plan(actor, action, argument);
    assertThat(nations.confirm(actor, edit).isOk()).isTrue();
    store.succeed();
  }

  @Test
  void onlyGovernorsFoundAndOnlyInvitedMayorsJoin() {
    assertThat(nations.preview(ASSISTANT, LandEdit.Action.CREATE, "River"))
        .isEqualTo(Result.err(NationService.Problem.MAYOR));
    assertThat(nations.preview(OTHER_TOWN_OWNER, LandEdit.Action.CREATE, "River"))
        .isEqualTo(Result.err(NationService.Problem.GOVERNOR));
    commit(OWNER, LandEdit.Action.CREATE, "River");
    assertThat(nations.preview(OTHER_TOWN_OWNER, LandEdit.Action.JOIN, "River"))
        .isEqualTo(Result.err(NationService.Problem.NOT_INVITED));
    commit(OWNER, LandEdit.Action.INVITE, "Bastion");
    var join = plan(OTHER_TOWN_OWNER, LandEdit.Action.JOIN, "river");
    commit(OWNER, LandEdit.Action.REMOVE, "Bastion");
    assertThat(nations.confirm(OTHER_TOWN_OWNER, join))
        .isEqualTo(Result.err(NationService.Problem.STALE));
    assertThat(book.of(TOWN_B)).isEmpty();
  }

  @Test
  void membershipIncludesOnlySharedBuildingAndStopsOnLeave() {
    commit(OWNER, LandEdit.Action.CREATE, "River");
    commit(OWNER, LandEdit.Action.INVITE, "Bastion");
    var join = plan(OTHER_TOWN_OWNER, LandEdit.Action.JOIN, "River");
    assertThat(nations.confirm(OTHER_TOWN_OWNER, join).isOk()).isTrue();
    assertThat(book.audience(OTHER_TOWN_OWNER)).isEmpty();
    assertThat(book.together(TOWN_A, TOWN_B)).isFalse();
    store.succeed();
    assertThat(book.audience(MEMBER).orElseThrow()).contains(OTHER_TOWN_OWNER);
    var shared = claim(TOWN_A, 0, 0);
    var build = new Act(Action.BUILD, Subject.BLOCK);
    assertThat(state.trustOf(OTHER_TOWN_OWNER, shared, build)).isEqualTo(TrustLevel.GUEST);
    assertThat(state.trustOf(OTHER_TOWN_OWNER, shared.withResident(Optional.of(MEMBER)), build))
        .isEqualTo(TrustLevel.OUTSIDER);
    assertThat(
            state.trustOf(OTHER_TOWN_OWNER, shared, new Act(Action.OPEN_CONTAINER, Subject.BLOCK)))
        .isEqualTo(TrustLevel.OUTSIDER);
    assertThat(
            state.trustOf(OTHER_TOWN_OWNER, shared, new Act(Action.DAMAGE_ENTITY, Subject.BLOCK)))
        .isEqualTo(TrustLevel.OUTSIDER);
    assertThat(towns.checkDisband(OWNER, "Aegis"))
        .isEqualTo(Result.err(List.of(new TownProblem.LeaveNation())));
    assertThat(nations.preview(OWNER, LandEdit.Action.LEAVE, ""))
        .isEqualTo(Result.err(NationService.Problem.TRANSFER_FIRST));
    commit(OWNER, LandEdit.Action.TRANSFER, "Bastion");
    assertThat(book.of(TOWN_A).orElseThrow().lead()).isEqualTo(TOWN_A);
    commit(OTHER_TOWN_OWNER, LandEdit.Action.ACCEPT, "");
    assertThat(book.of(TOWN_A).orElseThrow().lead()).isEqualTo(TOWN_B);
    commit(OWNER, LandEdit.Action.LEAVE, "");
    assertThat(book.audience(MEMBER)).isEmpty();
    assertThat(state.trustOf(OTHER_TOWN_OWNER, shared, build)).isEqualTo(TrustLevel.OUTSIDER);
    commit(OTHER_TOWN_OWNER, LandEdit.Action.DISSOLVE, "");
    assertThat(book.of(TOWN_B)).isEmpty();
  }

  @Test
  void aRetiredPairDoesNotReviveWhenLeaving() {
    state
        .guests()
        .putAlliance(TownAlliance.between(TOWN_A, TOWN_B, TOWN_A, TownAlliance.Status.ACTIVE));
    commit(OWNER, LandEdit.Action.CREATE, "River");
    commit(OWNER, LandEdit.Action.INVITE, "Bastion");
    assertThat(state.guests().allied(TOWN_A, TOWN_B)).isTrue();
    commit(OTHER_TOWN_OWNER, LandEdit.Action.JOIN, "River");
    commit(OTHER_TOWN_OWNER, LandEdit.Action.LEAVE, "");
    assertThat(state.guests().allied(TOWN_A, TOWN_B)).isFalse();
    assertThat(book.together(TOWN_A, TOWN_B)).isFalse();
  }
}
