package com.shepherdjerred.thestorm.creative.adapter.livemap;

import com.flowpowered.math.vector.Vector2d;
import com.shepherdjerred.thestorm.core.livemap.OldPlaces;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.creative.domain.CreativeCopy;
import com.shepherdjerred.thestorm.creative.domain.PlotId;
import com.shepherdjerred.thestorm.creative.domain.PlotMarker;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import de.bluecolored.bluemap.api.markers.ShapeMarker;
import de.bluecolored.bluemap.api.math.Color;
import de.bluecolored.bluemap.api.math.Shape;
import java.util.List;
import java.util.function.Consumer;
import java.util.function.Predicate;
import org.bukkit.World;
import org.jspecify.annotations.Nullable;

/**
 * "Plots" and "Old plots" marker sets on the creative world's maps only. Survival maps are never
 * asked for these sets. Empty cells are not passed in. Labels appear on interaction, not
 * continuously on the map.
 */
public final class LiveMapPlots {

  private static final String SET_ID = "thestorm-plots";
  private static final String OLD_SET_ID = OldPlaces.PREFIX + "plots";
  private static final float MARKER_Y = 64;
  private static final Color LINE = new Color(0x4D, 0xCC, 0xC4, 1f);
  private static final Color FILL = new Color(0x4D, 0xCC, 0xC4, 0.25f);

  private final World world;
  private @Nullable Consumer<BlueMapAPI> onEnable;

  public LiveMapPlots(World world) {
    this.world = world;
  }

  /** Redraws on the main thread each time BlueMap starts, including after a reload. */
  public void start(Scheduler scheduler, Runnable redraw) {
    Consumer<BlueMapAPI> listener = api -> scheduler.runOnMainThread(redraw);
    onEnable = listener;
    BlueMapAPI.onEnable(listener);
  }

  public void stop() {
    var listener = onEnable;
    if (listener != null) {
      BlueMapAPI.unregisterListener(listener);
      onEnable = null;
    }
  }

  /** Draws each plot in the old set when {@code old} says so, and in the current set otherwise. */
  public void draw(List<PlotMarker> markers, Predicate<PlotId> old) {
    BlueMapAPI.getInstance().ifPresent(api -> draw(api, markers, old));
  }

  private void draw(BlueMapAPI api, List<PlotMarker> markers, Predicate<PlotId> old) {
    var current = MarkerSet.builder().label(CreativeCopy.mapSetLabel()).toggleable(true).build();
    var older =
        MarkerSet.builder()
            .label(CreativeCopy.mapSetLabelOld())
            .toggleable(true)
            .defaultHidden(OldPlaces.hiddenByDefault())
            .build();
    for (var marker : markers) {
      var id = marker.id().x() + "_" + marker.id().z();
      (old.test(marker.id()) ? older : current).put(id, shape(marker));
    }
    api.getWorld(world)
        .ifPresent(blue -> {
          for (var map : blue.getMaps()) {
            map.getMarkerSets().put(SET_ID, current);
            replaceOld(map, older);
          }
        });
  }

  private static void replaceOld(BlueMapMap map, MarkerSet older) {
    if (older.getMarkers().isEmpty()) {
      map.getMarkerSets().remove(OLD_SET_ID);
    } else {
      map.getMarkerSets().put(OLD_SET_ID, older);
    }
  }

  private static ShapeMarker shape(PlotMarker marker) {
    var east = marker.maxX() + 1.0;
    var south = marker.maxZ() + 1.0;
    var outline =
        new Shape(
            List.of(
                new Vector2d(marker.minX(), marker.minZ()),
                new Vector2d(east, marker.minZ()),
                new Vector2d(east, south),
                new Vector2d(marker.minX(), south)));
    return ShapeMarker.builder()
        .label(marker.label())
        .shape(outline, MARKER_Y)
        .depthTestEnabled(false)
        .lineColor(LINE)
        .fillColor(FILL)
        .lineWidth(2)
        .build();
  }
}
