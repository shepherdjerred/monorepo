package com.shepherdjerred.thestorm.towns.domain.claiming;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.ASSISTANT;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.FOUNDED;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_B;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.chunk;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.claim;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.region.AdminRegion;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** When building in a chunk tries to claim it, and who may turn that on or off. */
final class AutoClaimTest {

  private static final AutoClaim RULE = new AutoClaim(8);
  private static final UUID CAMP = UUID.fromString("00000000-0000-4000-8000-0000000000c1");

  private final Map<ChunkPos, Claim> claims = new HashMap<>();

  private final ClaimMap map =
      new ClaimMap() {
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
          return Optional.empty();
        }
      };

  private void hold(Claim claim) {
    claims.put(claim.chunk(), claim);
  }

  @Test
  void aBorderingChunkIsClaimedOnceEnoughBlocksArePlaced() {
    hold(claim(TOWN_A, 0, 0));

    assertThat(RULE.shouldClaim(Fixtures.townA(), chunk(1, 0), 7, map)).isFalse();
    assertThat(RULE.shouldClaim(Fixtures.townA(), chunk(1, 0), 8, map)).isTrue();
    assertThat(RULE.shouldClaim(Fixtures.townA(), chunk(0, -1), 9, map)).isTrue();
  }

  @Test
  void aChunkTouchingOnlyAtACornerIsNotClaimed() {
    hold(claim(TOWN_A, 0, 0));

    assertThat(RULE.shouldClaim(Fixtures.townA(), chunk(1, 1), 8, map)).isFalse();
    assertThat(RULE.shouldClaim(Fixtures.townA(), chunk(2, 0), 8, map)).isFalse();
  }

  @Test
  void aChunkSomeoneHoldsIsLeftAlone() {
    hold(claim(TOWN_A, 0, 0));
    hold(claim(TOWN_A, 1, 0));
    hold(claim(TOWN_B, 0, 1));

    assertThat(RULE.shouldClaim(Fixtures.townA(), chunk(1, 0), 8, map)).isFalse();
    assertThat(RULE.shouldClaim(Fixtures.townA(), chunk(0, 1), 8, map)).isFalse();
  }

  @Test
  void anotherTownsLandDoesNotCount() {
    hold(claim(TOWN_B, 0, 0));

    assertThat(RULE.shouldClaim(Fixtures.townA(), chunk(1, 0), 8, map)).isFalse();
    assertThat(RULE.shouldClaim(Fixtures.townB(), chunk(1, 0), 8, map)).isTrue();
  }

  @Test
  void aHoldingWithNoLandClaimsNothing() {
    assertThat(RULE.shouldClaim(Fixtures.townA(), chunk(0, 0), 100, map)).isFalse();
  }

  @Test
  void turningItOffStopsIt() {
    hold(claim(TOWN_A, 0, 0));
    var off = Fixtures.townA().withAutoClaim(false);

    assertThat(off.autoClaim()).isFalse();
    assertThat(RULE.shouldClaim(off, chunk(1, 0), 8, map)).isFalse();
    assertThat(RULE.shouldClaim(off.withAutoClaim(true), chunk(1, 0), 8, map)).isTrue();
  }

  @Test
  void newHoldingsStartWithItOnAndCharteringKeepsTheSetting() {
    var camp = Town.camp(CAMP, "Camp", FOUNDED, OWNER);

    assertThat(camp.autoClaim()).isTrue();
    assertThat(Town.found(TOWN_B, "Bastion", FOUNDED, OWNER).autoClaim()).isTrue();
    assertThat(camp.withAutoClaim(false).chartered("Aegis", 1).autoClaim()).isFalse();
    assertThat(camp.withAutoClaim(false).withMember(MEMBER, TownRole.MEMBER).autoClaim()).isFalse();
  }

  @Test
  void townOwnersAndAssistantsAndCampOwnersMayToggleIt() {
    var town = Fixtures.townA();
    var camp = Town.camp(CAMP, "Camp", FOUNDED, OWNER).withMember(MEMBER, TownRole.MEMBER);

    assertThat(AutoClaim.mayToggle(town, OWNER)).isEmpty();
    assertThat(AutoClaim.mayToggle(town, ASSISTANT)).isEmpty();
    assertThat(AutoClaim.mayToggle(town, MEMBER))
        .contains(new ClaimProblem.CannotManageClaims(TownRole.MEMBER));
    assertThat(AutoClaim.mayToggle(camp, OWNER)).isEmpty();
    assertThat(AutoClaim.mayToggle(camp, MEMBER))
        .contains(new ClaimProblem.CannotManageClaims(TownRole.MEMBER));
  }

  @Test
  void theThresholdIsAtLeastOneBlock() {
    assertThatThrownBy(() -> new AutoClaim(0)).isInstanceOf(IllegalArgumentException.class);
    assertThat(new AutoClaim(1).blocks()).isEqualTo(1);
  }
}
