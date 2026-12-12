package com.shepherdjerred.thestorm.towns.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageIndex;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.region.RegionProfile;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** The towns a player owns now and the historical towns whose catalog site names them. */
final class HeritageTownsTest {

  private static final UUID CAROL = UUID.fromString("00000000-0000-4000-8000-0000000000c1");
  private static final UUID DAVE = UUID.fromString("00000000-0000-4000-8000-0000000000d1");

  private final HeritageSite oldHall = site("Old Hall", "Old_Hall", 0, CAROL, DAVE);
  private final HeritageSite mill = site("The Mill", "Mill", 1, DAVE);
  private final HeritageSite ruin = site("Ruin", "", 2, CAROL);
  private final TownsState state = new TownsState(new RegionIndex(List.of()));
  private final HeritageRead heritage = new HeritageTowns(state);

  @BeforeEach
  void load() {
    state.attachHeritage(new HeritageIndex(List.of(oldHall, mill, ruin)));
    state.load(
        new TownsSnapshot(
            List.of(
                Fixtures.townA(),
                Town.historical(id(oldHall), "Old_Hall", Fixtures.FOUNDED),
                Town.found(id(mill), "Mill", Fixtures.FOUNDED, DAVE)),
            List.of()));
  }

  @Test
  void aProvenEditorSeesTheHistoricalTownsStillInCustody() {
    var towns = heritage.townsOf(CAROL);

    assertThat(towns.owned()).isEmpty();
    assertThat(towns.reclaimable())
        .containsExactly(new HeritageRead.TownRef(id(oldHall), "Old_Hall", "Old Hall"));
  }

  @Test
  void anOwnedTownIsNoLongerReclaimable() {
    var towns = heritage.townsOf(DAVE);

    assertThat(towns.owned())
        .containsExactly(new HeritageRead.TownRef(id(mill), "Mill", "The Mill"));
    assertThat(towns.reclaimable())
        .containsExactly(new HeritageRead.TownRef(id(oldHall), "Old_Hall", "Old Hall"));
  }

  @Test
  void aPlayerTownOwnerOwnsTheirTownAndAMemberOwnsNothing() {
    assertThat(heritage.townsOf(Fixtures.OWNER).owned())
        .containsExactly(new HeritageRead.TownRef(Fixtures.TOWN_A, "Aegis", "Aegis"));
    assertThat(heritage.townsOf(Fixtures.MEMBER).owned()).isEmpty();
    assertThat(heritage.townsOf(Fixtures.NOMAD))
        .isEqualTo(new HeritageRead.PlayerTowns(List.of(), List.of()));
  }

  @Test
  void onlyTownsInCustodyInviteAReclaimHint() {
    var listings = new TownListings(state);

    assertThat(listings.awaitsMayor("old hall")).isTrue();
    assertThat(listings.awaitsMayor("The Mill")).isFalse();
    assertThat(listings.awaitsMayor("Ruin")).isFalse();
    assertThat(listings.awaitsMayor("Aegis")).isFalse();
  }

  private static UUID id(HeritageSite site) {
    return site.activeTownId().orElseThrow();
  }

  private static HeritageSite site(String name, String townName, int chunk, UUID... editors) {
    var kind = townName.equals("Mill") ? HeritageSite.Kind.PLAYER : HeritageSite.Kind.HERITAGE;
    var named =
        List.of(editors).stream()
            .map(editor -> new HeritageSite.Editor(editor, editor.equals(CAROL) ? "Carol" : "Dave"))
            .toList();
    return new HeritageSite(
        name.toLowerCase(Locale.ROOT).replace(' ', '-'),
        name,
        kind,
        townName,
        "world",
        RegionProfile.SAFE,
        Set.of(new HeritageSite.Chunk(chunk, 0)),
        List.of(),
        Set.of(),
        named,
        "survey");
  }
}
