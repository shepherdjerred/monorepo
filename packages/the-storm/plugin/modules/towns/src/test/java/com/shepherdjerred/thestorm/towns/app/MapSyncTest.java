package com.shepherdjerred.thestorm.towns.app;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_B;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TRUSTED_OUTSIDER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.chunk;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.claim;
import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimLimits;
import com.shepherdjerred.thestorm.towns.domain.claiming.Claiming;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageIndex;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite;
import com.shepherdjerred.thestorm.towns.domain.map.Outline;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelDefinition;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelKind;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelsConfig;
import com.shepherdjerred.thestorm.towns.domain.region.BlockCorner;
import com.shepherdjerred.thestorm.towns.domain.region.Cuboid;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.region.RegionProfile;
import com.shepherdjerred.thestorm.towns.domain.town.MembershipPolicy;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.OptionalInt;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** The web map follows claims, unclaims, renames, deletes and reloads. */
final class MapSyncTest {

  private static final UUID OLD_HALL = UUID.fromString("00000000-0000-4000-8000-0000000000aa");

  private final FakeTownsStore store = new FakeTownsStore();
  private final TownsState state = new TownsState(new RegionIndex(List.of()));
  private final FakeMap map = new FakeMap();
  private final MapSync sync = new MapSync(state, map, MapSyncTest::playerName);
  private final Settling settling =
      new Settling(
          state,
          store,
          new Clocks(
              InstantSource.fixed(Instant.parse("2026-09-25T12:00:00Z")),
              new SplittableRandom(1),
              Runnable::run,
              failure -> {}),
          sync);
  private final TownService towns =
      new TownService(
          settling, new Claiming(Fixtures.claimPolicy()), player -> OptionalInt.empty());
  private final MembershipService members =
      new MembershipService(
          settling,
          new MembershipPolicy(60, 30),
          new MembershipService.Hooks(
              player -> OptionalInt.empty(),
              ClaimLimits.flat(10),
              MembershipService.Departures.NONE));

  @BeforeEach
  void load() {
    store.seed(Fixtures.townA(), claim(TOWN_A, 0, 0));
    store.seed(Fixtures.townB(), claim(TOWN_B, 20, 20));
    state.load(store.snapshot());
    sync.redrawAll();
  }

  @Test
  void everyTownIsDrawnWhenTheMapStarts() {
    assertThat(map.drawn.keySet()).containsExactlyInAnyOrder(TOWN_A, TOWN_B);
    assertThat(map.names).containsEntry(TOWN_A, "Aegis");
    assertThat(pieces(TOWN_A)).hasSize(1);
  }

  @Test
  void publicTownContactsFollowCommittedMembership() {
    assertThat(requireNonNull(map.residents.get(TOWN_A)).mayor().id()).isEqualTo(OWNER);
    assertThat(members.invite(OWNER, new PlayerRef(TRUSTED_OUTSIDER, "Bea")).isOk()).isTrue();
    assertThat(members.accept(TRUSTED_OUTSIDER, "Aegis").isOk()).isTrue();
    assertThat(requireNonNull(map.residents.get(TOWN_A)).others())
        .doesNotContain(new TownMap.Resident(TRUSTED_OUTSIDER, "Bea"));
    store.succeed();
    assertThat(requireNonNull(map.residents.get(TOWN_A)).others())
        .contains(new TownMap.Resident(TRUSTED_OUTSIDER, "Bea"));
  }

  @Test
  void aClaimRedrawsItsTownAsOnePiece() {
    var _ = towns.claim(OWNER, chunk(1, 0));
    store.succeed();

    var outline = pieces(TOWN_A).getFirst();
    assertThat(outline.ring())
        .containsExactly(
            new Outline.Corner(0, 0),
            new Outline.Corner(32, 0),
            new Outline.Corner(32, 16),
            new Outline.Corner(0, 16));
  }

  @Test
  void theLastUnclaimErasesTheTown() {
    var _ = towns.unclaim(OWNER, chunk(0, 0));
    store.succeed();

    assertThat(map.drawn).doesNotContainKey(TOWN_A);
  }

  @Test
  void aRenameRelabels() {
    var _ = members.rename(OWNER, "Arcadia");
    store.succeed();

    assertThat(map.names).containsEntry(TOWN_A, "Arcadia");
  }

  @Test
  void aCampIsLabelledWithItsOwnerAndAPersonalChunkWithItsResident() {
    var camp = campWithAPersonalChunk();

    assertThat(map.names).containsEntry(camp, "Camp Ada");
    assertThat(pieces(personalMarker()).getFirst().ring())
        .containsExactly(
            new Outline.Corner(656, 640),
            new Outline.Corner(672, 640),
            new Outline.Corner(672, 656),
            new Outline.Corner(656, 656));
  }

  @Test
  void charteringKeepsTheChunksAndResidentsAndRelabelsTheMap() {
    var camp = campWithAPersonalChunk();
    var before = state.claimsOf(camp);

    assertThat(towns.charter(NOMAD, "Harbor", 1).isOk()).isTrue();
    store.succeed();

    assertThat(state.claimsOf(camp)).usingRecursiveComparison().isEqualTo(before);
    assertThat(state.claimsOf(camp))
        .filteredOn(claim -> claim.chunk().equals(chunk(41, 40)))
        .singleElement()
        .extracting(claim -> claim.resident())
        .isEqualTo(java.util.Optional.of(TRUSTED_OUTSIDER));
    assertThat(state.town(camp).orElseThrow().isCamp()).isFalse();
    assertThat(map.names).containsEntry(camp, "Harbor");
  }

  private UUID campWithAPersonalChunk() {
    assertThat(towns.foundCamp(NOMAD, "Nomad").isOk()).isTrue();
    store.succeed();
    assertThat(towns.claim(NOMAD, chunk(40, 40)).isOk()).isTrue();
    store.succeed();
    assertThat(members.invite(NOMAD, new PlayerRef(TRUSTED_OUTSIDER, "Bea")).isOk()).isTrue();
    assertThat(members.accept(TRUSTED_OUTSIDER, state.townOf(NOMAD).orElseThrow().name()).isOk())
        .isTrue();
    store.succeed();
    assertThat(towns.claim(TRUSTED_OUTSIDER, chunk(41, 40)).isOk()).isTrue();
    store.succeed();
    assertThat(towns.personal(TRUSTED_OUTSIDER, chunk(41, 40)).isOk()).isTrue();
    store.succeed();
    return state.townOf(NOMAD).orElseThrow().id();
  }

  private UUID personalMarker() {
    return map.names.entrySet().stream()
        .filter(entry -> entry.getValue().equals("Bea"))
        .map(java.util.Map.Entry::getKey)
        .findFirst()
        .orElseThrow();
  }

  private static String playerName(UUID id) {
    if (id.equals(NOMAD)) {
      return "Ada";
    }
    if (id.equals(TRUSTED_OUTSIDER)) {
      return "Bea";
    }
    return "a player";
  }

  @Test
  void aDeletedTownIsErased() {
    var _ = towns.disband(OWNER, "Aegis");
    store.succeed();

    assertThat(map.drawn).doesNotContainKey(TOWN_A);
    assertThat(map.drawn).containsKey(TOWN_B);
  }

  @Test
  void aHistoricalTownWithLandDoesNotStopTheRestOfTheMap() {
    store.seed(Town.historical(OLD_HALL, "Old_Hall", Fixtures.FOUNDED), claim(OLD_HALL, 30, 30));
    state.reload(store.snapshot());
    state.attachHeritage(new HeritageIndex(List.of(exactSite())));

    sync.redrawAll();

    assertThat(map.drawn.keySet())
        .containsExactlyInAnyOrder(TOWN_A, TOWN_B, OLD_HALL, heritageId());
    assertThat(map.names).containsEntry(OLD_HALL, "Old_Hall");
    assertThat(map.old)
        .containsExactlyInAnyOrderEntriesOf(
            Map.of(OLD_HALL, TownMap.Old.TOWN, heritageId(), TownMap.Old.HERITAGE));
  }

  @Test
  void aHeritageSiteIsAnOldTownUntilItsTownHasAMayor() {
    var site = staffHeldSite();
    var town = site.activeTownId().orElseThrow();
    store.seed(Town.historical(town, site.activeTownName(), Fixtures.FOUNDED));
    state.reload(store.snapshot());
    state.attachHeritage(new HeritageIndex(List.of(site)));
    sync.redrawAll();
    assertThat(map.old).containsExactly(Map.entry(heritageId(), TownMap.Old.TOWN));

    assertThat(
            members
                .assignHistoricalMayor(site.activeTownName(), new PlayerRef(NOMAD, "Ada"))
                .isOk())
        .isTrue();
    store.succeed();

    assertThat(map.old).containsExactly(Map.entry(heritageId(), TownMap.Old.HERITAGE));
  }

  @Test
  void onlyRentalHoldingsAreCurrent() {
    state.attachParcels(
        new ParcelBook(
            new ParcelsConfig(
                List.of(
                    holding("avenue", ParcelKind.RENTAL_SHOP, 0, 10),
                    holding("market", ParcelKind.PERMANENT_SHOP, 20, 0),
                    holding("embassy", ParcelKind.HERITAGE, 40, 0))),
            InstantSource.fixed(Instant.EPOCH)));

    sync.redrawAll();

    assertThat(map.drawn).hasSize(5);
    assertThat(map.old)
        .containsExactlyInAnyOrderEntriesOf(
            Map.of(
                holdingId("market"), TownMap.Old.HERITAGE,
                holdingId("embassy"), TownMap.Old.HERITAGE));
  }

  private static ParcelDefinition holding(String id, ParcelKind kind, int x, long rent) {
    return new ParcelDefinition(
        id,
        id,
        kind,
        new Cuboid("world", new BlockCorner(x, 64, 0), new BlockCorner(x + 7, 70, 7)),
        Set.of(),
        "Test holding",
        rent);
  }

  private static UUID holdingId(String id) {
    return UUID.nameUUIDFromBytes(("holding:" + id).getBytes(StandardCharsets.UTF_8));
  }

  @Test
  void aFailedSaveRedrawsEverythingFromStorage() {
    var _ = towns.claim(OWNER, chunk(1, 0));
    map.erasedAll = 0;

    store.fail();

    assertThat(map.erasedAll).isEqualTo(1);
    assertThat(pieces(TOWN_A).getFirst().ring()).hasSize(4);
    assertThat(pieces(TOWN_A).getFirst().ring()).contains(new Outline.Corner(16, 16));
  }

  @Test
  void preservedCuboidsUseExactBlockEdgesRatherThanExpandedChunks() {
    var site =
        heritage(
            Set.of(),
            new Cuboid("world", new BlockCorner(164, -64, -40), new BlockCorner(290, 319, 46)));
    state.attachHeritage(new HeritageIndex(List.of(site)));
    sync.redrawAll();

    assertThat(pieces(heritageId()).getFirst().ring())
        .containsExactly(
            new Outline.Corner(164, -40),
            new Outline.Corner(291, -40),
            new Outline.Corner(291, 47),
            new Outline.Corner(164, 47));
    assertThat(site.contains(163, 64, 0)).isFalse();
    assertThat(site.contains(291, 64, 0)).isFalse();
  }

  @Test
  void explicitProtectedChunksAndNegativeCuboidsKeepTheirSeparateExactEdges() {
    var site =
        heritage(
            Set.of(new HeritageSite.Chunk(-2, -3)),
            new Cuboid("world", new BlockCorner(-13, -64, 6), new BlockCorner(-3, 319, 8)));
    state.attachHeritage(new HeritageIndex(List.of(site)));
    sync.redrawAll();

    assertThat(pieces(heritageId())).hasSize(2);
    assertThat(pieces(heritageId()).getFirst().ring())
        .containsExactly(
            new Outline.Corner(-32, -48),
            new Outline.Corner(-16, -48),
            new Outline.Corner(-16, -32),
            new Outline.Corner(-32, -32));
    assertThat(pieces(heritageId()).getLast().ring())
        .containsExactly(
            new Outline.Corner(-13, 6),
            new Outline.Corner(-2, 6),
            new Outline.Corner(-2, 9),
            new Outline.Corner(-13, 9));
    assertThat(site.contains(-16, 64, 7)).isFalse();
    assertThat(site.contains(-4, 64, 7)).isTrue();
  }

  private static HeritageSite exactSite() {
    return heritage(
        Set.of(), new Cuboid("world", new BlockCorner(0, -64, 0), new BlockCorner(15, 319, 15)));
  }

  private static HeritageSite staffHeldSite() {
    return heritage(
        "Silk_Town",
        Set.of(),
        new Cuboid("world", new BlockCorner(0, -64, 0), new BlockCorner(15, 319, 15)));
  }

  private static HeritageSite heritage(Set<HeritageSite.Chunk> chunks, Cuboid area) {
    return heritage("", chunks, area);
  }

  private static HeritageSite heritage(
      String activeTownName, Set<HeritageSite.Chunk> chunks, Cuboid area) {
    return new HeritageSite(
        "exact",
        "Exact heritage",
        HeritageSite.Kind.HERITAGE,
        activeTownName,
        "world",
        RegionProfile.PRESERVE,
        chunks,
        List.of(area),
        Set.of(),
        List.of(),
        "Native test footprint");
  }

  private static UUID heritageId() {
    return UUID.nameUUIDFromBytes("heritage:exact".getBytes(StandardCharsets.UTF_8));
  }

  private List<Outline> pieces(UUID town) {
    return requireNonNull(requireNonNull(map.drawn.get(town)).get("world"));
  }

  /** Remembers what it shows. */
  private static final class FakeMap implements TownMap {

    final Map<UUID, Map<String, List<Outline>>> drawn = new LinkedHashMap<>();
    final Map<UUID, String> names = new LinkedHashMap<>();
    final Map<UUID, Residents> residents = new LinkedHashMap<>();
    final Map<UUID, Old> old = new LinkedHashMap<>();
    final List<UUID> erased = new ArrayList<>();
    int erasedAll;

    @Override
    public void draw(UUID townId, String name, Map<String, List<Outline>> outlines) {
      drawn.put(townId, outlines);
      names.put(townId, name);
      old.remove(townId);
    }

    @Override
    public void drawOld(Old kind, UUID id, String name, Map<String, List<Outline>> outlines) {
      draw(id, name, outlines);
      old.put(id, kind);
    }

    @Override
    public void drawTown(
        UUID townId, String name, Map<String, List<Outline>> outlines, Residents roster) {
      draw(townId, name, outlines);
      residents.put(townId, roster);
    }

    @Override
    public void erase(UUID townId) {
      drawn.remove(townId);
      old.remove(townId);
      residents.remove(townId);
      erased.add(townId);
    }

    @Override
    public void eraseAll() {
      drawn.clear();
      old.clear();
      residents.clear();
      erasedAll++;
    }
  }
}
