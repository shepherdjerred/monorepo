package com.shepherdjerred.thestorm.towns.domain.area;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelDefinition;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelKind;
import com.shepherdjerred.thestorm.towns.domain.parcel.ProtectedParcel;
import com.shepherdjerred.thestorm.towns.domain.region.AdminRegion;
import com.shepherdjerred.thestorm.towns.domain.region.BlockCorner;
import com.shepherdjerred.thestorm.towns.domain.region.Cuboid;
import com.shepherdjerred.thestorm.towns.domain.region.RegionAreas;
import com.shepherdjerred.thestorm.towns.domain.region.RegionProfile;
import com.shepherdjerred.thestorm.towns.domain.region.RegionSpawns;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Which area each kind of land is, and what crossing between two areas says. */
final class AreaTransitionTest {

  private static final UUID CAMP = UUID.fromString("00000000-0000-4000-8000-0000000000c1");
  private static final Cuboid BOX =
      new Cuboid(Fixtures.WORLD, new BlockCorner(0, -64, 0), new BlockCorner(15, 319, 15));
  private static final Map<UUID, Town> TOWNS =
      Map.of(
          Fixtures.TOWN_A,
          Fixtures.townA(),
          Fixtures.TOWN_B,
          Fixtures.townB(),
          CAMP,
          Town.camp(CAMP, "Alex", Fixtures.FOUNDED, Fixtures.NOMAD));

  private static final Area SPAWN = area(heritage("spawn", "Spawn", RegionProfile.SAFE));
  private static final Area AEGIS = area(Fixtures.land(Fixtures.TOWN_A));
  private static final Area BASTION = area(Fixtures.land(Fixtures.TOWN_B, ClaimFlag.PVP));
  private static final Area WILD = area(new Land.Wilderness());

  @Test
  void everyKindOfLandIsAnArea() {
    assertThat(WILD).isEqualTo(Area.WILDERNESS);
    assertThat(SPAWN)
        .isEqualTo(
            new Area(Area.Kind.SPAWN, "heritage:spawn", "Spawn", Optional.of(Area.SAFE_ZONE)));
    assertThat(AEGIS)
        .isEqualTo(new Area(Area.Kind.TOWN, "town:" + Fixtures.TOWN_A, "Aegis", Optional.empty()));
    assertThat(area(Fixtures.land(CAMP)))
        .isEqualTo(new Area(Area.Kind.CAMP, "town:" + CAMP, "Alex", Optional.empty()));
    assertThat(area(new Land.RegionLand(region("arena", "The Colosseum", RegionProfile.ARENA))))
        .isEqualTo(new Area(Area.Kind.ARENA, "region:arena", "The Colosseum", Optional.empty()));
    assertThat(area(new Land.RegionLand(region("spawn", "Spawn", RegionProfile.SAFE))))
        .isEqualTo(new Area(Area.Kind.SPAWN, "region:spawn", "Spawn", Optional.of(Area.SAFE_ZONE)));
    assertThat(area(new Land.ParcelLand(parcel())))
        .isEqualTo(new Area(Area.Kind.PARCEL, "parcel:mill", "The Mill", Optional.empty()));
    assertThat(area(heritage("ashford", "Ashford", RegionProfile.PRESERVE)))
        .isEqualTo(new Area(Area.Kind.HERITAGE, "heritage:ashford", "Ashford", Optional.empty()));
    assertThat(
            Area.of(
                new Land.WorkLand(region("work", "Plot reset", RegionProfile.PRESERVE)),
                AreaTransitionTest::town,
                Set.of("spawn")))
        .isEmpty();
  }

  @Test
  void heritageNamesTheAreaWhateverLiesBeneath() {
    var site = site("spawn", "Spawn", RegionProfile.SAFE);
    for (Land underlying :
        List.of(
            new Land.Wilderness(),
            new Land.ParcelLand(parcel()),
            new Land.RegionLand(region("spawn", "Spawn Plaza", RegionProfile.SAFE)),
            Fixtures.land(Fixtures.TOWN_A))) {
      assertThat(area(new Land.HeritageLand(site, Set.of(), underlying))).isEqualTo(SPAWN);
    }
  }

  @Test
  void arenaInsideSpawnHasItsOwnEntryAndExitTitles() {
    var site = site("spawn", "Spawn", RegionProfile.SAFE);
    var court = new Land.RegionLand(region("fort-ember", "Fort Ember", RegionProfile.ARENA));
    var inside = area(new Land.HeritageLand(site, Set.of(), court));
    assertNotice(
        SPAWN, inside, notice("Leaving Spawn · Entering Fort Ember", "Fort Ember", "Arena"));
    assertNotice(
        inside,
        SPAWN,
        notice("Leaving Fort Ember · Entering Spawn · safe zone", "Spawn", "Leaving Fort Ember"));
    assertThat(AreaTransition.between(inside, area(court))).isEmpty();
  }

  @Test
  void transitionTable() {
    var colosseum = area(heritage("colosseum", "The Colosseum", RegionProfile.ARENA));
    var camp = area(Fixtures.land(CAMP));
    var mill = area(new Land.ParcelLand(parcel()));
    var arena = area(new Land.RegionLand(region("arena", "The Colosseum", RegionProfile.ARENA)));
    assertNotice(WILD, SPAWN, notice("Entering Spawn · safe zone", "Spawn", "Safe zone"));
    assertNotice(SPAWN, WILD, notice("Leaving Spawn · Wilderness", "Wilderness", "Leaving Spawn"));
    assertNotice(WILD, AEGIS, notice("Entering Aegis (town)", "Aegis", "Town"));
    assertNotice(
        AEGIS,
        WILD,
        notice("Leaving Aegis (town) · Wilderness", "Wilderness", "Leaving Aegis (town)"));
    assertNotice(
        AEGIS,
        BASTION,
        notice("Leaving Aegis (town) · Entering Bastion (town)", "Bastion", "Town"));
    assertNotice(
        SPAWN,
        colosseum,
        notice("Leaving Spawn · Entering The Colosseum", "The Colosseum", "Heritage site"));
    assertNotice(WILD, camp, notice("Entering Alex's camp", "Alex", "Camp"));
    assertNotice(
        AEGIS, mill, notice("Leaving Aegis (town) · Entering The Mill", "The Mill", "Plot"));
    assertNotice(WILD, arena, notice("Entering The Colosseum", "The Colosseum", "Arena"));
  }

  @Test
  void stayingInTheSameAreaSaysNothing() {
    assertThat(AreaTransition.between(WILD, WILD)).isEmpty();
    assertThat(AreaTransition.between(SPAWN, SPAWN)).isEmpty();
    var otherChunk = area(new Land.TownLand(Fixtures.claim(Fixtures.TOWN_A, 5, 5, ClaimFlag.PVP)));
    assertThat(AreaTransition.between(AEGIS, otherChunk)).isEmpty();
  }

  @Test
  void theSameCrossingIsToldOncePerCooldown() {
    var throttle = new AreaThrottle(AreaThrottle.COOLDOWN_MILLIS);
    var player = Fixtures.NOMAD;
    assertThat(throttle.shouldTell(player, WILD, SPAWN, 0)).isTrue();
    assertThat(throttle.shouldTell(player, SPAWN, WILD, 1_000)).isTrue();
    assertThat(throttle.shouldTell(player, WILD, SPAWN, 2_000)).isFalse();
    assertThat(throttle.shouldTell(Fixtures.MEMBER, WILD, SPAWN, 2_000)).isTrue();
    assertThat(throttle.shouldTell(player, WILD, SPAWN, 5_000)).isTrue();
    assertThat(throttle.shouldTell(player, SPAWN, WILD, 5_500)).isFalse();
    assertThat(throttle.shouldTell(player, SPAWN, WILD, 6_000)).isTrue();
    throttle.forget(player);
    assertThat(throttle.shouldTell(player, WILD, SPAWN, 6_100)).isTrue();
    assertThatThrownBy(() -> new AreaThrottle(-1)).isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void modesParseOnlyTheirOwnIds() {
    for (var mode : AreaMessageMode.values()) {
      assertThat(AreaMessageMode.parse(mode.id())).isEqualTo(mode);
    }
    assertThat(AreaMessageMode.DEFAULT).isEqualTo(AreaMessageMode.CHAT);
    for (var bad : List.of("", "CHAT", "Chat", "bossbar", " chat")) {
      assertThatThrownBy(() -> AreaMessageMode.parse(bad))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessageContaining("unknown area message mode");
    }
  }

  private static void assertNotice(Area from, Area to, AreaNotice expected) {
    assertThat(AreaTransition.between(from, to)).contains(expected);
  }

  private static AreaNotice notice(String line, String title, String subtitle) {
    return new AreaNotice(line, title, subtitle);
  }

  private static Town town(UUID id) {
    return Optional.ofNullable(TOWNS.get(id)).orElseThrow();
  }

  private static Area area(Land land) {
    return Area.of(land, AreaTransitionTest::town, Set.of("spawn")).orElseThrow();
  }

  private static Land heritage(String id, String name, RegionProfile profile) {
    return new Land.HeritageLand(site(id, name, profile), Set.of(), new Land.Wilderness());
  }

  private static HeritageSite site(String id, String name, RegionProfile profile) {
    return new HeritageSite(
        id,
        name,
        HeritageSite.Kind.SERVER,
        "",
        Fixtures.WORLD,
        profile,
        Set.of(),
        List.of(BOX),
        Set.of(),
        List.of(),
        "Fixture provenance.");
  }

  private static AdminRegion region(String id, String name, RegionProfile profile) {
    return new AdminRegion(
        id,
        name,
        new RegionAreas(List.of(), List.of(BOX)),
        List.of(),
        RegionSpawns.unlimited(),
        profile);
  }

  private static ProtectedParcel parcel() {
    return new ProtectedParcel(
        new ParcelDefinition(
            "mill", "The Mill", ParcelKind.HERITAGE, BOX, Set.of(), "Fixture survey.", 0),
        Set.of(),
        ProtectedParcel.Phase.UNOWNED,
        RegionProfile.PRESERVE);
  }
}
