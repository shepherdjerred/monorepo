package com.shepherdjerred.thestorm.creative.adapter.livemap;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.creative.app.ClaimBook;
import com.shepherdjerred.thestorm.creative.domain.CreativeConfig;
import com.shepherdjerred.thestorm.creative.domain.PlotId;
import com.shepherdjerred.thestorm.creative.domain.PlotMarkers;
import com.shepherdjerred.thestorm.creative.domain.PlotSurface;
import com.shepherdjerred.thestorm.creative.domain.StoredClaim;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.api.BlueMapWorld;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.bukkit.World;
import org.junit.jupiter.api.Test;

/** The shipped plot catalog and new claims, split between the two plot sets. */
final class LiveMapPlotsTest {

  private static final UUID NEWCOMER = UUID.fromString("00000000-0000-4000-8000-000000000002");

  private final Map<String, MarkerSet> sets = new HashMap<>();
  private final World world = mock(World.class);
  private final CreativeConfig config =
      ConfigFiles.load(
          Path.of("../../../server/owned/plugins/TheStorm/creative.yml"), CreativeConfig.class);
  private final ClaimBook book = new ClaimBook(config.catalog());

  @Test
  void everyPlotIsInExactlyOneSet() {
    var before = PlotMarkers.select("creative", config, book.marked()).size();
    draw();
    assertThat(ids("thestorm-plots")).isEmpty();
    assertThat(ids("thestorm-old-plots")).hasSize(before);

    var taken =
        book.marked().stream()
            .map(view -> view.id())
            .filter(id -> ids("thestorm-old-plots").contains(key(id)))
            .findFirst()
            .orElseThrow();
    book.put(claim(taken));
    draw();

    assertThat(ids("thestorm-plots")).containsExactly(key(taken));
    assertThat(ids("thestorm-old-plots")).hasSize(before - 1).doesNotContain(key(taken));
  }

  @Test
  void aWorldWithoutOldPlotsHasNoOldSet() {
    draw();
    assertThat(requireNonNull(sets.get("thestorm-old-plots")).isDefaultHidden()).isFalse();

    for (var plot : config.catalog().plots()) {
      book.put(claim(plot.plotId()));
    }
    draw();

    assertThat(sets).containsOnlyKeys("thestorm-plots");
  }

  private void draw() {
    var api = mock(BlueMapAPI.class);
    var blue = mock(BlueMapWorld.class);
    var map = mock(BlueMapMap.class);
    when(api.getWorld(world)).thenReturn(Optional.of(blue));
    when(blue.getMaps()).thenReturn(List.of(map));
    when(map.getMarkerSets()).thenReturn(sets);
    try (var blueMap = mockStatic(BlueMapAPI.class)) {
      blueMap.when(BlueMapAPI::getInstance).thenReturn(Optional.of(api));
      new LiveMapPlots(world)
          .draw(PlotMarkers.select("creative", config, book.marked()), book::fromOlderMap);
    }
  }

  private Set<String> ids(String set) {
    return requireNonNull(sets.get(set)).getMarkers().keySet();
  }

  private static String key(PlotId id) {
    return id.x() + "_" + id.z();
  }

  private static StoredClaim claim(PlotId id) {
    return new StoredClaim(
        id,
        Optional.of(NEWCOMER),
        false,
        true,
        "",
        "",
        Map.of(),
        Set.of(),
        PlotSurface.DEFAULT,
        Optional.empty(),
        false,
        true);
  }
}
