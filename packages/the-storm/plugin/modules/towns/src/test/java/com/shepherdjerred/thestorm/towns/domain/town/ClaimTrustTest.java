package com.shepherdjerred.thestorm.towns.domain.town;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.ASSISTANT;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OTHER_TOWN_OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_B;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TRUSTED_OUTSIDER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.claim;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel;
import java.util.EnumSet;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/** Claim trust: build, containers and switches on one chunk for one outsider, nothing more. */
final class ClaimTrustTest {

  private static final EnumSet<Action> GRANTED =
      EnumSet.of(
          Action.BUILD,
          Action.BREAK,
          Action.PLACE_ENTITY,
          Action.OPEN_CONTAINER,
          Action.INTERACT,
          Action.USE_REDSTONE);

  private final Town aegis = Fixtures.townA();

  @ParameterizedTest
  @EnumSource(Action.class)
  void aTrustedOutsiderGetsOnlyBuildContainersAndSwitches(Action action) {
    var trusted = claim(TOWN_A, 0, 0).withTrust(TRUSTED_OUTSIDER, true);
    var act = new Act(action, Subject.BLOCK);

    assertThat(ClaimTrust.of(aegis, trusted, TRUSTED_OUTSIDER, act))
        .isEqualTo(GRANTED.contains(action) ? TrustLevel.TRUSTED : TrustLevel.OUTSIDER);
    assertThat(ClaimTrust.coveredByClaimTrust(action)).isEqualTo(GRANTED.contains(action));
    assertThat(ClaimTrust.of(aegis, trusted, NOMAD, act)).isEqualTo(TrustLevel.OUTSIDER);
  }

  @Test
  void trustStaysOnItsChunk() {
    var trustedHere = claim(TOWN_A, 0, 0).withTrust(TRUSTED_OUTSIDER, true);
    var elsewhere = claim(TOWN_A, 1, 0);
    var build = new Act(Action.BUILD, Subject.BLOCK);

    assertThat(ClaimTrust.of(aegis, trustedHere, TRUSTED_OUTSIDER, build))
        .isEqualTo(TrustLevel.TRUSTED);
    assertThat(ClaimTrust.of(aegis, elsewhere, TRUSTED_OUTSIDER, build))
        .isEqualTo(TrustLevel.OUTSIDER);
  }

  @Test
  void membersKeepTheirRankWhateverTheTrustList() {
    var claim = claim(TOWN_A, 0, 0).withTrust(MEMBER, true);
    var hurt = new Act(Action.DAMAGE_ENTITY, Subject.ANIMAL);

    assertThat(ClaimTrust.of(aegis, claim, OWNER, hurt)).isEqualTo(TrustLevel.OWNER);
    assertThat(ClaimTrust.of(aegis, claim, MEMBER, hurt)).isEqualTo(TrustLevel.TRUSTED);
  }

  @Test
  void aPersonalChunkTrustsOnlyItsResident() {
    var personal = claim(TOWN_A, 0, 0).withResident(java.util.Optional.of(MEMBER));
    var build = new Act(Action.BUILD, Subject.BLOCK);

    assertThat(ClaimTrust.of(aegis, personal, MEMBER, build)).isEqualTo(TrustLevel.TRUSTED);
    assertThat(ClaimTrust.of(aegis, personal, OWNER, build)).isEqualTo(TrustLevel.OUTSIDER);
  }

  private static final ClaimTrust.Friends NOMAD_IS_FRIENDS_WITH_OWNER_AND_MEMBER =
      (host, guest) -> guest.equals(NOMAD) && (host.equals(OWNER) || host.equals(MEMBER));

  private final ClaimTrust withFriends =
      ClaimTrust.withFriends(NOMAD_IS_FRIENDS_WITH_OWNER_AND_MEMBER);

  @ParameterizedTest
  @EnumSource(Action.class)
  void aFriendOfTheOwnerGetsOnlyClaimTrustOnAFriendsChunk(Action action) {
    var open = claim(TOWN_A, 0, 0).withFlag(ClaimFlag.FRIENDS, true);
    var act = new Act(action, Subject.BLOCK);

    assertThat(withFriends.trust(aegis, open, NOMAD, act))
        .isEqualTo(GRANTED.contains(action) ? TrustLevel.TRUSTED : TrustLevel.OUTSIDER);
  }

  @Test
  void aFriendOfTheResidentGetsAccessOnAPersonalChunk() {
    var personal =
        claim(TOWN_A, 0, 0)
            .withFlag(ClaimFlag.FRIENDS, true)
            .withResident(java.util.Optional.of(MEMBER));
    var build = new Act(Action.BUILD, Subject.BLOCK);
    var teleport = new Act(Action.TELEPORT_INTO, Subject.LOCATION);

    assertThat(withFriends.trust(aegis, personal, NOMAD, build)).isEqualTo(TrustLevel.TRUSTED);
    assertThat(withFriends.trust(aegis, personal, NOMAD, teleport)).isEqualTo(TrustLevel.OUTSIDER);
    assertThat(withFriends.trust(aegis, personal, MEMBER, build)).isEqualTo(TrustLevel.TRUSTED);
  }

  @Test
  void theOwnersFriendsGetNothingOnSomeoneElsesPersonalChunk() {
    var personal =
        claim(TOWN_A, 0, 0)
            .withFlag(ClaimFlag.FRIENDS, true)
            .withResident(java.util.Optional.of(ASSISTANT));
    var friendsOfOwnerOnly = ClaimTrust.withFriends((host, guest) -> host.equals(OWNER));

    assertThat(
            friendsOfOwnerOnly.trust(aegis, personal, NOMAD, new Act(Action.BUILD, Subject.BLOCK)))
        .isEqualTo(TrustLevel.OUTSIDER);
  }

  @Test
  void aSharedChunkFollowsTheOwnersFriendsNotAMembers() {
    var open = claim(TOWN_A, 0, 0).withFlag(ClaimFlag.FRIENDS, true);
    var build = new Act(Action.BUILD, Subject.BLOCK);
    var friendOfMemberOnly = ClaimTrust.withFriends((host, guest) -> host.equals(MEMBER));

    assertThat(friendOfMemberOnly.trust(aegis, open, NOMAD, build)).isEqualTo(TrustLevel.OUTSIDER);
  }

  @Test
  void missingFlagsGiveLimitedGuestAccessWhileExplicitOffBlocksFriends() {
    var closed = claim(TOWN_A, 0, 0);
    var open = closed.withFlag(ClaimFlag.FRIENDS, true);
    var build = new Act(Action.BUILD, Subject.BLOCK);

    assertThat(withFriends.trust(aegis, closed, NOMAD, build)).isEqualTo(TrustLevel.GUEST);
    assertThat(withFriends.trust(aegis, closed.withFlag(ClaimFlag.FRIENDS, false), NOMAD, build))
        .isEqualTo(TrustLevel.OUTSIDER);
    assertThat(withFriends.trust(aegis, open, OTHER_TOWN_OWNER, build))
        .isEqualTo(TrustLevel.OUTSIDER);
    assertThat(ClaimTrust.of(aegis, open, NOMAD, build)).isEqualTo(TrustLevel.OUTSIDER);
  }

  @Test
  void theClaimMustBeTheTowns() {
    assertThatThrownBy(() ->
            ClaimTrust.of(aegis, claim(TOWN_B, 0, 0), NOMAD, new Act(Action.BUILD, Subject.BLOCK)))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void untrustingRemovesOnlyThatPlayer() {
    var claim = claim(TOWN_A, 0, 0).withTrust(TRUSTED_OUTSIDER, true).withTrust(NOMAD, true);

    assertThat(claim.withTrust(NOMAD, false).trusted()).containsExactly(TRUSTED_OUTSIDER);
    assertThat(claim.withFlag(ClaimFlag.PVP, true).trusted())
        .containsExactlyInAnyOrder(TRUSTED_OUTSIDER, NOMAD);
  }
}
