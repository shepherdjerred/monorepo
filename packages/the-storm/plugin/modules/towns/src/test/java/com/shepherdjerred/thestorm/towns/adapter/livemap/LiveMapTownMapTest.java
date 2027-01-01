package com.shepherdjerred.thestorm.towns.adapter.livemap;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.towns.app.HeritageTownImport;
import com.shepherdjerred.thestorm.towns.app.MapSync;
import com.shepherdjerred.thestorm.towns.app.ParcelBook;
import com.shepherdjerred.thestorm.towns.app.TownMap;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageConfig;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageIndex;
import com.shepherdjerred.thestorm.towns.domain.map.Outline;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelKind;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelsConfig;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.api.BlueMapWorld;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Server;
import org.bukkit.World;
import org.junit.jupiter.api.Test;

/** The shipped heritage sites and holdings, drawn as the live server draws them. */
final class LiveMapTownMapTest {

  private static final Path OWNED = Path.of("../../../server/owned/plugins/TheStorm");
  private static final Set<String> SETS =
      Set.of("thestorm-towns", "thestorm-old-towns", "thestorm-old-heritage");

  private final Server server = mock(Server.class);
  private final BlueMapAPI api = mock(BlueMapAPI.class);
  private final Map<String, Map<String, MarkerSet>> maps = new HashMap<>();
  private final HeritageConfig heritage =
      ConfigFiles.load(OWNED.resolve("heritage.yml"), HeritageConfig.class);
  private final ParcelsConfig parcels =
      ConfigFiles.load(OWNED.resolve("parcels.yml"), ParcelsConfig.class);
  private final List<Town> imported =
      HeritageTownImport.plan(heritage.sites(), List.of(), Set.of(), Instant.EPOCH).towns();

  @Test
  void everyShippedPlaceIsInExactlyOneSet() {
    redraw(() -> {
      var drawn = new ArrayList<String>();
      maps.values()
          .forEach(sets -> sets.values().forEach(set -> drawn.addAll(set.getMarkers().keySet())));

      assertThat(maps.values()).allSatisfy(sets -> assertThat(SETS).containsAll(sets.keySet()));
      assertThat(drawn).doesNotHaveDuplicates().hasSize(shapes());
      assertThat(count("thestorm-towns")).isEqualTo(rentals());
      assertThat(count("thestorm-old-towns"))
          .isGreaterThanOrEqualTo((int) imported.stream().filter(Town::historicalCustody).count());
    });
  }

  @Test
  void aWorldGetsOnlyTheSetsItHasPlacesFor() {
    redraw(() ->
        assertThat(requireNonNull(maps.get("settlement")))
            .containsOnlyKeys("thestorm-old-heritage"));
  }

  @Test
  void oldPlacesStartVisibleForNow() {
    redraw(() ->
        assertThat(requireNonNull(maps.get("world")).values())
            .allSatisfy(set -> assertThat(set.isDefaultHidden()).isFalse()));
  }

  private int count(String id) {
    return maps.values().stream()
        .mapToInt(sets -> sets.containsKey(id) ? sets.get(id).getMarkers().size() : 0)
        .sum();
  }

  private int rentals() {
    return (int)
        parcels.parcels().stream()
            .filter(parcel -> parcel.kind() == ParcelKind.RENTAL_SHOP)
            .count();
  }

  /** Every shape drawn, counted before it reaches a marker set. */
  private int shapes() {
    var counter = new ShapeCounter();
    new MapSync(state(), counter).redrawAll();
    return counter.shapes;
  }

  private static final class ShapeCounter implements TownMap {
    private int shapes;

    @Override
    public void draw(UUID townId, String name, Map<String, List<Outline>> outlines) {
      outlines.values().forEach(pieces -> shapes += pieces.size());
    }

    @Override
    public void erase(UUID townId) {}

    @Override
    public void eraseAll() {}
  }

  private TownsState state() {
    var state = new TownsState(new RegionIndex(List.of()));
    imported.forEach(state::addTown);
    state.attachHeritage(new HeritageIndex(heritage.sites()));
    state.attachParcels(new ParcelBook(parcels, InstantSource.fixed(Instant.EPOCH)));
    return state;
  }

  private void redraw(Runnable check) {
    heritage.sites().forEach(site -> maps.computeIfAbsent(site.world(), this::world));
    parcels.parcels().forEach(parcel -> maps.computeIfAbsent(parcel.area().world(), this::world));
    try (var blue = mockStatic(BlueMapAPI.class)) {
      blue.when(BlueMapAPI::getInstance).thenReturn(Optional.of(api));
      new MapSync(state(), new LiveMapTownMap(server)).redrawAll();
      check.run();
    }
  }

  private Map<String, MarkerSet> world(String name) {
    Map<String, MarkerSet> sets = new HashMap<>();
    var world = mock(World.class);
    var blue = mock(BlueMapWorld.class);
    var map = mock(BlueMapMap.class);
    when(server.getWorld(name)).thenReturn(world);
    when(api.getWorld(world)).thenReturn(Optional.of(blue));
    when(blue.getMaps()).thenReturn(List.of(map));
    when(map.getMarkerSets()).thenReturn(sets);
    return sets;
  }
}
