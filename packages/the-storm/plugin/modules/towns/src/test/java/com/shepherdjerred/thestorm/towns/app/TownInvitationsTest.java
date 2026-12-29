package com.shepherdjerred.thestorm.towns.app;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.ASSISTANT;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.claim;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.DelegatedCommand;
import com.shepherdjerred.thestorm.towns.app.TownInvitations.Offer;
import com.shepherdjerred.thestorm.towns.app.TownInvitations.Right;
import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.claiming.Claiming;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.GuestPass;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.SplittableRandom;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

final class TownInvitationsTest {
  private static final InstantSource CLOCK = InstantSource.fixed(Instant.EPOCH);
  private static final PlayerRef HELPER = new PlayerRef(NOMAD, "Frog");
  private final FakeTownsStore store = new FakeTownsStore();
  private final TownsState state = new TownsState(new RegionIndex(List.of()));
  private final Offer builder =
      new Offer(HELPER, Right.BUILD, false, Optional.of(Duration.ofHours(2)));
  private final Offer visit =
      new Offer(HELPER, Right.VISIT, false, Optional.of(Duration.ofMinutes(30)));
  private final TownInvitations panel =
      new TownInvitations(
          new TownService(
              new Settling(
                  state,
                  store,
                  new Clocks(
                      CLOCK,
                      new SplittableRandom(3),
                      Runnable::run,
                      failure -> {
                        throw new AssertionError(failure);
                      }),
                  TownEvents.NONE),
              new Claiming(Fixtures.claimPolicy()),
              id -> OptionalInt.empty()));

  @BeforeEach
  void load() {
    store.seed(
        Fixtures.townA(),
        claim(TOWN_A, 0, 0),
        claim(TOWN_A, 1, 0).withResident(Optional.of(MEMBER)));
    state.attachClock(CLOCK);
    state.load(store.snapshot());
  }

  @Test
  void builderBindsSharedScopeAndRechecksRoleAndDelegation() {
    var member = panel.scope(MEMBER).orElseThrow();
    assertThat(member.shared()).hasSize(1);
    assertThat(panel.preview(MEMBER, member, builder)).isEmpty();
    var leader = panel.scope(ASSISTANT).orElseThrow();
    var review = panel.preview(ASSISTANT, leader, builder).orElseThrow();
    assertThat(store.pending()).isZero();
    assertThat(panel.confirm(OWNER, review)).isEmpty();
    state.replaceTown(Fixtures.townA().withMember(ASSISTANT, TownRole.MEMBER));
    assertThat(panel.confirm(ASSISTANT, review)).isEmpty();
    var owner = panel.scope(OWNER).orElseThrow();
    var next = panel.preview(OWNER, owner, builder).orElseThrow();
    state.removeClaim(claim(TOWN_A, 0, 0).chunk());
    state.addClaim(claim(TOWN_A, 2, 0));
    assertThat(panel.confirm(OWNER, next)).isEmpty();
    DelegatedCommand.run(() -> assertThat(panel.scope(OWNER)).isEmpty());
    assertThat(store.pending()).isZero();
  }

  @Test
  void visitBecomesVisibleAfterSaveAndRemovingItLeavesTheBuilderGrant() {
    var scope = panel.scope(OWNER).orElseThrow();
    var review = panel.preview(OWNER, scope, visit).orElseThrow();
    var save = panel.confirm(OWNER, review).orElseThrow();
    assertThat(panel.confirm(OWNER, review)).isEmpty();
    assertThat(state.guests().isGuest(NOMAD, TOWN_A, CLOCK.instant())).isFalse();
    assertThat(save).isNotDone();
    store.succeed();
    assertThat(save).isDone();
    assertThat(panel.active(OWNER)).hasSize(1);
    var add = panel.preview(OWNER, scope, builder).orElseThrow();
    assertThat(panel.confirm(OWNER, add)).isPresent();
    assertThat(
            state.land().grants().active(TOWN_A, NOMAD, LandReceipt.Kind.BUILDER, CLOCK.instant()))
        .isFalse();
    store.succeed();
    assertThat(panel.active(OWNER)).hasSize(2);
    var remove =
        panel
            .preview(OWNER, scope, new Offer(HELPER, Right.VISIT, true, Optional.empty()))
            .orElseThrow();
    assertThat(panel.confirm(OWNER, remove)).isPresent();
    store.succeed();
    assertThat(panel.active(OWNER))
        .singleElement()
        .satisfies(invite -> assertThat(invite.key().scope()).isEqualTo(LandReceipt.Kind.BUILDER));
  }

  @Test
  void legacyGuestExpiryAndClaimWithoutIssuerRemainVisibleOnlyToLeaders() {
    var end = Instant.EPOCH.plusSeconds(60);
    state.guests().putGuestPass(new GuestPass(TOWN_A, NOMAD, OWNER, end));
    state.replaceClaim(claim(TOWN_A, 0, 0).withTrust(NOMAD, true));
    var seen = panel.active(ASSISTANT);
    assertThat(seen).hasSize(2);
    assertThat(seen)
        .anyMatch(row ->
            row.expires().equals(Optional.of(end)) && row.issuer().equals(Optional.of(OWNER)));
    assertThat(seen).anyMatch(row -> row.key().chunk().isPresent() && row.issuer().isEmpty());
    assertThat(panel.active(MEMBER)).isEmpty();
  }
}
