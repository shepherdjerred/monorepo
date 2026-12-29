package com.shepherdjerred.thestorm.towns.app;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.ASSISTANT;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OTHER_TOWN_OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_B;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.claim;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageIndex;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlags;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.region.RegionProfile;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** The in-memory index: resolving land, invariants, and trust from membership. */
final class TownsStateTest {

  /** Fixtures' test region covers chunks -2..1 on both axes. */
  private final TownsState state =
      new TownsState(new RegionIndex(List.of(Fixtures.region("spawn"))));

  @BeforeEach
  void load() {
    state.load(
        new TownsSnapshot(
            List.of(Fixtures.townA(), Fixtures.townB()),
            List.of(claim(TOWN_A, 10, 10, ClaimFlag.PVP), claim(TOWN_B, 20, 20))));
  }

  @Test
  void positionsResolveToRegionClaimOrWilderness() {
    assertThat(state.landAt("world", 0, 64, 0)).isInstanceOf(Land.RegionLand.class);
    assertThat(state.landAt("world", 160, 64, 175))
        .isEqualTo(new Land.TownLand(claim(TOWN_A, 10, 10, ClaimFlag.PVP)));
    assertThat(state.landAt("world", 159, 64, 160)).isEqualTo(new Land.Wilderness());
    assertThat(state.landAt("world_nether", 160, 64, 160)).isEqualTo(new Land.Wilderness());
  }

  @Test
  void regionsWinOverClaims() {
    state.addClaim(claim(TOWN_A, 0, 0));

    assertThat(state.landAt("world", 1, 64, 1)).isInstanceOf(Land.RegionLand.class);
  }

  @Test
  void inheritedFriendAccessIsLimitedAndExplicitOffIsRespected() {
    var build = new Act(Action.BUILD, Subject.BLOCK);
    var open = claim(TOWN_A, 10, 10, ClaimFlag.FRIENDS);
    var closed = claim(TOWN_A, 11, 10);
    assertThat(state.trustOf(NOMAD, open, build)).isEqualTo(TrustLevel.OUTSIDER);

    state.attachFriends((host, guest) -> host.equals(OWNER) && guest.equals(NOMAD));

    assertThat(state.trustOf(NOMAD, open, build)).isEqualTo(TrustLevel.TRUSTED);
    assertThat(state.trustOf(NOMAD, closed, build)).isEqualTo(TrustLevel.GUEST);
    assertThat(state.trustOf(NOMAD, closed.withFlag(ClaimFlag.FRIENDS, false), build))
        .isEqualTo(TrustLevel.OUTSIDER);
    assertThat(state.trustOf(OTHER_TOWN_OWNER, open, build)).isEqualTo(TrustLevel.OUTSIDER);
  }

  @Test
  void trustComesFromMembershipAndClaimTrust() {
    var build = new Act(Action.BUILD, Subject.BLOCK);
    var claim = claim(TOWN_A, 10, 10).withTrust(NOMAD, true);
    assertThat(state.trustOf(OWNER, claim, build)).isEqualTo(TrustLevel.OWNER);
    assertThat(state.trustOf(ASSISTANT, claim, build)).isEqualTo(TrustLevel.TRUSTED);
    assertThat(state.trustOf(OTHER_TOWN_OWNER, claim, build)).isEqualTo(TrustLevel.OUTSIDER);
    assertThat(state.trustOf(NOMAD, claim, build)).isEqualTo(TrustLevel.TRUSTED);
    assertThat(state.trustOf(NOMAD, claim, new Act(Action.DAMAGE_ENTITY, Subject.ANIMAL)))
        .isEqualTo(TrustLevel.OUTSIDER);
    var unknown = new Claim(Fixtures.chunk(0, 0), UUID.randomUUID(), ClaimFlags.none());
    assertThatThrownBy(() -> state.trustOf(OWNER, unknown, build))
        .isInstanceOf(IllegalStateException.class);
  }

  @Test
  void aReplacedTownMovesItsMembersAndName() {
    var renamed = Fixtures.townA().renamed("Arcadia").withoutMember(ASSISTANT);
    state.replaceTown(renamed);

    assertThat(state.named("aegis")).isEmpty();
    assertThat(state.named("ARCADIA")).contains(renamed);
    assertThat(state.townOf(ASSISTANT)).isEmpty();
    assertThat(state.townIdOf(OWNER)).contains(TOWN_A);
    assertThat(state.townIdOf(ASSISTANT)).isEmpty();
  }

  @Test
  void membershipPortReflectsRemovedMembersAndTownIdentity() {
    TownMembership membership = state;
    assertThat(membership.isMember(ASSISTANT, TOWN_A)).isTrue();
    assertThat(membership.manages(ASSISTANT, TOWN_A)).isTrue();
    assertThat(membership.isMember(ASSISTANT, TOWN_B)).isFalse();
    assertThat(membership.manages(ASSISTANT, TOWN_B)).isFalse();
    TownMembership minimalDouble = player -> Optional.empty();
    assertThat(minimalDouble.manages(ASSISTANT, TOWN_A)).isFalse();
    state.replaceTown(Fixtures.townA().withoutMember(ASSISTANT));
    assertThat(membership.isMember(ASSISTANT, TOWN_A)).isFalse();
  }

  @Test
  void aReplacedTownMayNotTakeAnotherTownsNameOrMembers() {
    assertThatThrownBy(() -> state.replaceTown(Fixtures.townA().renamed("Bastion")))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(
            () -> state.replaceTown(Fixtures.townA().withMember(OTHER_TOWN_OWNER, TownRole.MEMBER)))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(() ->
            state.replaceTown(Town.found(UUID.randomUUID(), "Nowhere", Fixtures.FOUNDED, NOMAD)))
        .isInstanceOf(IllegalStateException.class);
  }

  @Test
  void townsAreFoundByMemberAndByNameIgnoringCase() {
    assertThat(state.townOf(ASSISTANT)).contains(Fixtures.townA());
    assertThat(state.townOf(NOMAD)).isEmpty();
    assertThat(state.named("AEGIS")).contains(Fixtures.townA());
    assertThat(state.named("Carthage")).isEmpty();
  }

  @Test
  void claimsAreCountedPerTown() {
    state.addClaim(claim(TOWN_A, 11, 10));

    assertThat(state.claimCount(TOWN_A)).isEqualTo(2);
    assertThat(state.claimCount(TOWN_B)).isEqualTo(1);
    assertThat(state.claimsOf(TOWN_A)).hasSize(2);
    state.removeClaim(Fixtures.chunk(11, 10));
    state.removeClaim(Fixtures.chunk(10, 10));
    assertThat(state.claimCount(TOWN_A)).isZero();
    assertThat(state.removeClaim(Fixtures.chunk(10, 10))).isEmpty();
  }

  @Test
  void removingATownReleasesItsClaimsAndMembers() {
    var released = state.removeTown(TOWN_A);

    assertThat(released).containsExactly(claim(TOWN_A, 10, 10, ClaimFlag.PVP));
    assertThat(state.landAt("world", 160, 64, 160)).isEqualTo(new Land.Wilderness());
    assertThat(state.townOf(OWNER)).isEmpty();
    assertThat(state.named("Aegis")).isEmpty();
    assertThat(state.claimCount(TOWN_A)).isZero();
    assertThat(state.removeTown(TOWN_A)).isEmpty();
  }

  @Test
  void replacingAClaimChangesItsFlags() {
    state.replaceClaim(claim(TOWN_A, 10, 10));

    assertThat(state.claimAt(Fixtures.chunk(10, 10))).contains(claim(TOWN_A, 10, 10));
    assertThatThrownBy(() -> state.replaceClaim(claim(TOWN_B, 10, 10)))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(() -> state.replaceClaim(claim(TOWN_A, 50, 50)))
        .isInstanceOf(IllegalStateException.class);
  }

  @Test
  void reloadingReplacesEverything() {
    state.addClaim(claim(TOWN_A, 11, 10));

    state.reload(new TownsSnapshot(List.of(Fixtures.townB()), List.of(claim(TOWN_B, 20, 20))));

    assertThat(state.townOf(OWNER)).isEmpty();
    assertThat(state.named("Aegis")).isEmpty();
    assertThat(state.claimAt(Fixtures.chunk(10, 10))).isEmpty();
    assertThat(state.claimCount(TOWN_A)).isZero();
    assertThat(state.claimCount(TOWN_B)).isEqualTo(1);
    assertThat(state.townOf(OTHER_TOWN_OWNER)).contains(Fixtures.townB());
  }

  @Test
  void invariantsAreEnforced() {
    assertThatThrownBy(() -> state.addClaim(claim(TOWN_B, 10, 10)))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(() -> state.addClaim(claim(UUID.randomUUID(), 0, 50)))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(
            () -> state.addTown(Town.found(UUID.randomUUID(), "aegis", Fixtures.FOUNDED, NOMAD)))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(
            () -> state.addTown(Town.found(UUID.randomUUID(), "Carthage", Fixtures.FOUNDED, OWNER)))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(() -> state.addTown(Fixtures.townA()))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(() -> state.load(new TownsSnapshot(List.of(), List.of())))
        .isInstanceOf(IllegalStateException.class);
  }

  @Test
  void aHeritageFootprintIsAnOverlappingRegionAndSettledLand() {
    var site =
        new HeritageSite(
            "haven-keep",
            "Haven",
            HeritageSite.Kind.HERITAGE,
            "",
            "world",
            RegionProfile.PRESERVE,
            Set.of(new HeritageSite.Chunk(60, 60)),
            List.of(),
            Set.of(),
            List.of(),
            "Imported player town");
    state.attachHeritage(new HeritageIndex(List.of(site)));

    assertThat(state.regionOverlapping(new ChunkPos("world", 60, 60))).contains(site.asRegion());
    assertThat(state.regionOverlapping(new ChunkPos("world", 61, 60))).isEmpty();
    assertThat(state.regionOverlapping(new ChunkPos("frontier", 60, 60))).isEmpty();
    assertThat(state.settledChunks("world")).contains(new ChunkPos("world", 60, 60));
    assertThat(state.settledChunks("frontier")).doesNotContain(new ChunkPos("world", 60, 60));
  }

  @Test
  void memberResidencySummarizesTownRolesCampsAndHeritageFootprint() {
    var member = UUID.randomUUID();
    state.replaceTown(Fixtures.townA().withMember(member, TownRole.MEMBER));

    var campFounder = UUID.randomUUID();
    var campId = UUID.randomUUID();
    state.addTown(Town.camp(campId, "Camper", Fixtures.FOUNDED, campFounder));
    state.addClaim(claim(campId, 40, 40));

    var heritageOwner = UUID.randomUUID();
    var site =
        new HeritageSite(
            "haven-keep",
            "Haven",
            HeritageSite.Kind.PLAYER,
            "Haven",
            "world",
            RegionProfile.PRESERVE,
            Set.of(new HeritageSite.Chunk(60, 60), new HeritageSite.Chunk(60, 61)),
            List.of(),
            Set.of(new HeritageSite.Chunk(60, 60)),
            List.of(new HeritageSite.Editor(heritageOwner, "Mayor")),
            "Imported player town");
    state.attachHeritage(new HeritageIndex(List.of(site)));
    var heritageTownId = site.activeTownId().orElseThrow();
    state.addTown(Town.found(heritageTownId, "Haven", Fixtures.FOUNDED, heritageOwner));
    state.addClaim(claim(heritageTownId, 61, 60));

    assertThat(state.memberResidency(OWNER))
        .contains(new TownsState.MemberResidency("Aegis", "town", "owner", 1));
    assertThat(state.memberResidency(ASSISTANT))
        .contains(new TownsState.MemberResidency("Aegis", "town", "assistant", 1));
    assertThat(state.memberResidency(member))
        .contains(new TownsState.MemberResidency("Aegis", "town", "member", 1));
    assertThat(state.memberResidency(campFounder))
        .contains(new TownsState.MemberResidency("Camper", "camp", "owner", 1));
    assertThat(state.memberResidency(heritageOwner))
        .contains(new TownsState.MemberResidency("Haven", "town", "owner", 3));
    assertThat(state.memberResidency(NOMAD)).isEmpty();
  }
}
