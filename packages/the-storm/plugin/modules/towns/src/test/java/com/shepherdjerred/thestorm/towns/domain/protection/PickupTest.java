package com.shepherdjerred.thestorm.towns.domain.protection;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TRUSTED_OUTSIDER;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlags;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.Test;

/**
 * Items dropped on a claim are anyone's unless the claim keeps them private; someone else's death
 * drops and gifts stay the land's.
 */
final class PickupTest {

  private static final Land OPEN = Fixtures.land(TOWN_A);
  private static final Land PRIVATE = Fixtures.land(TOWN_A, ClaimFlag.PRIVATE_PICKUP);

  private final ProtectionEngine engine =
      new ProtectionEngine(Fixtures.trust(), PvpPreferences.EVERYONE);

  private Verdict pickup(java.util.UUID player, Land land, boolean kept) {
    return engine.decidePickup(Actor.player(player), land, kept);
  }

  @Test
  void anyoneMayPickUpWhatIsDroppedOnAClaimByDefault() {
    assertThat(pickup(NOMAD, OPEN, false).isAllowed()).isTrue();
    assertThat(pickup(MEMBER, OPEN, false).isAllowed()).isTrue();
    assertThat(ProtectionEngine.opensPickup(OPEN, false)).isTrue();
  }

  @Test
  void aPrivateClaimKeepsDropsForItsMembersAndTrustedPlayers() {
    var trusted =
        new Land.TownLand(
            new Claim(
                Fixtures.chunk(0, 0),
                TOWN_A,
                ClaimFlags.of(ClaimFlag.PRIVATE_PICKUP),
                Set.of(TRUSTED_OUTSIDER)));

    assertThat(pickup(OWNER, PRIVATE, false).isAllowed()).isTrue();
    assertThat(pickup(MEMBER, PRIVATE, false).isAllowed()).isTrue();
    assertThat(pickup(TRUSTED_OUTSIDER, trusted, false).isAllowed()).isTrue();
    assertThat(pickup(NOMAD, PRIVATE, false))
        .isEqualTo(new Verdict.Deny(new Denial.PrivatePickup(TOWN_A, Optional.empty())));
    assertThat(ProtectionEngine.opensPickup(PRIVATE, false)).isFalse();
  }

  @Test
  void friendsPickUpOnAPrivateClaimOnlyWhereItLetsFriendsIn() {
    var friendly =
        new ProtectionEngine(
            Fixtures.trust((host, player) -> host.equals(OWNER) && player.equals(NOMAD)),
            PvpPreferences.EVERYONE);
    var withFriends = Fixtures.land(TOWN_A, ClaimFlag.PRIVATE_PICKUP, ClaimFlag.FRIENDS);

    assertThat(friendly.decidePickup(Actor.player(NOMAD), withFriends, false).isAllowed()).isTrue();
    assertThat(friendly.decidePickup(Actor.player(NOMAD), PRIVATE, false).isAllowed()).isFalse();
  }

  @Test
  void aPersonalChunkNamesItsResident() {
    var personal =
        new Land.TownLand(
            new Claim(
                Fixtures.chunk(0, 0),
                TOWN_A,
                ClaimFlags.of(ClaimFlag.PRIVATE_PICKUP),
                Set.of(),
                Optional.of(MEMBER)));

    assertThat(pickup(MEMBER, personal, false).isAllowed()).isTrue();
    assertThat(pickup(OWNER, personal, false))
        .isEqualTo(new Verdict.Deny(new Denial.PrivatePickup(TOWN_A, Optional.of(MEMBER))));
  }

  @Test
  void anotherPlayersDeathDropOrGiftIsPrivateEvenOnPublicLand() {
    assertThat(pickup(NOMAD, OPEN, true).isAllowed()).isFalse();
    assertThat(pickup(NOMAD, PRIVATE, true).isAllowed()).isFalse();
    assertThat(pickup(MEMBER, OPEN, true).isAllowed()).isFalse();
    assertThat(pickup(OWNER, OPEN, true).isAllowed()).isFalse();
    assertThat(pickup(OWNER, new Land.RegionLand(Fixtures.region("spawn")), true).isAllowed())
        .isFalse();
    assertThat(pickup(NOMAD, Fixtures.land(TOWN_A, ClaimFlag.PUBLIC_ENTITIES), true).isAllowed())
        .isFalse();
    assertThat(ProtectionEngine.opensPickup(OPEN, true)).isFalse();
  }

  @Test
  void staffWithBypassPickUpAnywhere() {
    assertThat(engine.decidePickup(new Actor(NOMAD, true), PRIVATE, false).isAllowed()).isTrue();
    assertThat(engine.decidePickup(new Actor(NOMAD, true), OPEN, true).isAllowed()).isTrue();
  }

  @Test
  void otherLandDecidesPickupAsItAlwaysDid() {
    var wilderness = new Land.Wilderness();
    assertThat(pickup(NOMAD, wilderness, false).isAllowed()).isTrue();
    assertThat(pickup(NOMAD, wilderness, true).isAllowed()).isTrue();
    assertThat(ProtectionEngine.opensPickup(wilderness, false)).isFalse();
  }
}
