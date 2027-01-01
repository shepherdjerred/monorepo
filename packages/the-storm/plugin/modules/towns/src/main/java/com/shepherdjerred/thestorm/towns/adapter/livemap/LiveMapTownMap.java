package com.shepherdjerred.thestorm.towns.adapter.livemap;

import com.flowpowered.math.vector.Vector2d;
import com.google.common.html.HtmlEscapers;
import com.shepherdjerred.thestorm.core.livemap.OldPlaces;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.towns.app.TownMap;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.map.Outline;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import de.bluecolored.bluemap.api.markers.ShapeMarker;
import de.bluecolored.bluemap.api.math.Color;
import de.bluecolored.bluemap.api.math.Shape;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.stream.Collectors;
import org.bukkit.Server;
import org.jspecify.annotations.Nullable;

/**
 * Towns on BlueMap: each town's land as area markers in a "Towns" marker set on every map of its
 * world, and places from before the current world in sets of their own. Only loaded when BlueMap is
 * installed; BlueMap's types never leave this package. Called on the main thread; BlueMap's marker
 * sets may be changed from any thread.
 */
public final class LiveMapTownMap implements TownMap {

  private static final String CAMP_SET_ID = "thestorm-camps";
  private static final String CAMP_SET_LABEL = TownsCopy.mapSetCamps();
  private static final Layer TOWNS = new Layer("thestorm-towns", TownsCopy.mapSetTowns(), false);
  private static final Layer OLD_TOWNS =
      new Layer(
          OldPlaces.PREFIX + "towns", TownsCopy.mapSetOldTowns(), OldPlaces.hiddenByDefault());
  private static final Layer OLD_HERITAGE =
      new Layer(
          OldPlaces.PREFIX + "heritage",
          TownsCopy.mapSetOldHeritage(),
          OldPlaces.hiddenByDefault());

  /** Where the flat markers are drawn; BlueMap draws them over the terrain. */
  private static final float MARKER_Y = 64;

  /** The house teal (#4DCCC4): a solid border and a light fill. */
  private static final Color LINE = new Color(0x4D, 0xCC, 0xC4, 1f);

  private static final Color FILL = new Color(0x4D, 0xCC, 0xC4, 0.25f);

  /** A warm amber so a camp is distinct from a town. */
  private static final Color CAMP_LINE = new Color(0xE0, 0xA0, 0x45, 1f);

  private static final Color CAMP_FILL = new Color(0xE0, 0xA0, 0x45, 0.25f);

  /** A deeper mark for one member's chunk inside a camp. */
  private static final Color PERSONAL_LINE = new Color(0xC4, 0x78, 0x3A, 1f);

  private static final Color PERSONAL_FILL = new Color(0xC4, 0x78, 0x3A, 0.35f);

  private final Server server;
  private @Nullable Consumer<BlueMapAPI> onEnable;

  public LiveMapTownMap(Server server) {
    this.server = server;
  }

  /**
   * Starts listening for BlueMap: {@code redrawAll} runs on the main thread each time BlueMap
   * starts (and again after a reload, which drops every marker), to draw every town again.
   */
  public void start(Scheduler scheduler, Runnable redrawAll) {
    Consumer<BlueMapAPI> listener = api -> scheduler.runOnMainThread(redrawAll);
    onEnable = listener;
    BlueMapAPI.onEnable(listener);
  }

  /** Stops listening for BlueMap, for when the module stops. */
  public void stop() {
    var listener = onEnable;
    if (listener != null) {
      BlueMapAPI.unregisterListener(listener);
      onEnable = null;
    }
  }

  @Override
  public void drawCamp(
      UUID townId,
      String name,
      Map<String, List<Outline>> outlines,
      List<TownMap.Labelled> personal) {
    BlueMapAPI.getInstance()
        .ifPresent(api -> {
          erase(api, townId);
          outlines.forEach((worldName, pieces) ->
              paint(
                  api,
                  new Stroke(worldName, campPrefix(townId), name, pieces, CAMP_LINE, CAMP_FILL)));
          for (var i = 0; i < personal.size(); i++) {
            var piece = personal.get(i);
            var index = i;
            piece
                .outlines()
                .forEach((worldName, pieces) ->
                    paint(
                        api,
                        new Stroke(
                            worldName,
                            campPrefix(townId) + "p-" + index + "-",
                            piece.name(),
                            pieces,
                            PERSONAL_LINE,
                            PERSONAL_FILL)));
          }
        });
  }

  @Override
  public void draw(UUID townId, String name, Map<String, List<Outline>> outlines) {
    drawAreas(new Label(townId, name, "", TOWNS), outlines);
  }

  @Override
  public void drawTown(
      UUID townId, String name, Map<String, List<Outline>> outlines, TownMap.Residents residents) {
    drawAreas(new Label(townId, name, townDetails(name, residents), TOWNS), outlines);
  }

  @Override
  public void drawOld(TownMap.Old kind, UUID id, String name, Map<String, List<Outline>> outlines) {
    var layer =
        switch (kind) {
          case TOWN -> OLD_TOWNS;
          case HERITAGE -> OLD_HERITAGE;
        };
    drawAreas(new Label(id, name, "", layer), outlines);
  }

  private void drawAreas(Label label, Map<String, List<Outline>> outlines) {
    BlueMapAPI.getInstance()
        .ifPresent(api -> {
          erase(api, label.townId());
          outlines.forEach((worldName, pieces) -> drawWorld(api, label, worldName, pieces));
        });
  }

  /** A marker set for whole places. */
  private record Layer(String id, String label, boolean hidden) {}

  /** A town as its markers name it. */
  private record Label(UUID townId, String name, String detail, Layer layer) {}

  static String townDetails(String name, TownMap.Residents residents) {
    var others =
        residents.others().stream()
            .map(LiveMapTownMap::statsLink)
            .collect(Collectors.joining(", "));
    return "<strong>"
        + HtmlEscapers.htmlEscaper().escape(name)
        + "</strong>"
        + "<p>Mayor: "
        + statsLink(residents.mayor())
        + "</p>"
        + "<p>Residents: "
        + (others.isEmpty() ? TownsCopy.mapTownDetailsResidentsNone() : others)
        + "</p>"
        + "<a href=\"https://ts-mc.net/forums/\">"
        + TownsCopy.mapTownDetailsForums()
        + "</a>";
  }

  private static String statsLink(TownMap.Resident resident) {
    return "<a href=\"https://stats.ts-mc.net/player/"
        + resident.id()
        + "\">"
        + HtmlEscapers.htmlEscaper().escape(resident.name())
        + "</a>";
  }

  private void drawWorld(BlueMapAPI api, Label label, String worldName, List<Outline> pieces) {
    var townId = label.townId();
    var name = label.name();
    var world = server.getWorld(worldName);
    if (world == null) {
      throw new IllegalStateException(
          "town " + name + " holds land in unloaded world " + worldName);
    }
    api.getWorld(world)
        .ifPresent(blueWorld -> {
          for (var map : blueWorld.getMaps()) {
            var set = markers(map, label.layer());
            for (var i = 0; i < pieces.size(); i++) {
              var area = marker(name, pieces.get(i), LINE, FILL);
              if (!label.detail().isEmpty()) area.setDetail(label.detail());
              set.put(markerId(townId, i), area);
            }
          }
        });
  }

  @Override
  public void erase(UUID townId) {
    BlueMapAPI.getInstance().ifPresent(api -> erase(api, townId));
  }

  private static void erase(BlueMapAPI api, UUID townId) {
    var townPrefix = prefix(townId);
    var camps = campPrefix(townId);
    for (var map : api.getMaps()) {
      removePrefix(map.getMarkerSets().get(TOWNS.id()), townPrefix);
      for (var layer : List.of(OLD_TOWNS, OLD_HERITAGE)) {
        var set = map.getMarkerSets().get(layer.id());
        removePrefix(set, townPrefix);
        if (set != null && set.getMarkers().isEmpty()) {
          map.getMarkerSets().remove(layer.id());
        }
      }
      removePrefix(map.getMarkerSets().get(CAMP_SET_ID), camps);
    }
  }

  private static void removePrefix(@Nullable MarkerSet set, String markerPrefix) {
    if (set != null) {
      set.getMarkers().keySet().removeIf(id -> id.startsWith(markerPrefix));
    }
  }

  @Override
  public void eraseAll() {
    BlueMapAPI.getInstance()
        .ifPresent(api -> {
          for (var map : api.getMaps()) {
            var set = map.getMarkerSets().get(TOWNS.id());
            if (set != null) {
              set.getMarkers().clear();
            }
            var camps = map.getMarkerSets().get(CAMP_SET_ID);
            if (camps != null) {
              camps.getMarkers().clear();
            }
            map.getMarkerSets().remove(OLD_TOWNS.id());
            map.getMarkerSets().remove(OLD_HERITAGE.id());
          }
        });
  }

  private static MarkerSet markers(BlueMapMap map, Layer layer) {
    return map.getMarkerSets()
        .computeIfAbsent(
            layer.id(),
            id ->
                MarkerSet.builder()
                    .label(layer.label())
                    .toggleable(true)
                    .defaultHidden(layer.hidden())
                    .build());
  }

  private record Stroke(
      String worldName,
      String idPrefix,
      String name,
      List<Outline> pieces,
      Color line,
      Color fill) {}

  private void paint(BlueMapAPI api, Stroke stroke) {
    var world = server.getWorld(stroke.worldName());
    if (world == null) {
      throw new IllegalStateException(
          "claim " + stroke.name() + " holds land in unloaded world " + stroke.worldName());
    }
    api.getWorld(world)
        .ifPresent(blueWorld -> {
          for (var map : blueWorld.getMaps()) {
            var set = campMarkers(map);
            for (var i = 0; i < stroke.pieces().size(); i++) {
              set.put(
                  stroke.idPrefix() + i,
                  marker(stroke.name(), stroke.pieces().get(i), stroke.line(), stroke.fill()));
            }
          }
        });
  }

  private static MarkerSet campMarkers(BlueMapMap map) {
    return map.getMarkerSets()
        .computeIfAbsent(
            CAMP_SET_ID, id -> MarkerSet.builder().label(CAMP_SET_LABEL).toggleable(true).build());
  }

  private static ShapeMarker marker(String name, Outline outline, Color line, Color fill) {
    var holes = outline.holes().stream().map(LiveMapTownMap::shape).toArray(Shape[]::new);
    return ShapeMarker.builder()
        .label(name)
        .shape(shape(outline.ring()), MARKER_Y)
        .holes(holes)
        .depthTestEnabled(false)
        .lineColor(line)
        .fillColor(fill)
        .lineWidth(2)
        .build();
  }

  private static Shape shape(List<Outline.Corner> corners) {
    return new Shape(corners.stream().map(corner -> new Vector2d(corner.x(), corner.z())).toList());
  }

  private static String campPrefix(UUID townId) {
    return "camp-" + townId + "-";
  }

  private static String prefix(UUID townId) {
    return "town-" + townId + "-";
  }

  private static String markerId(UUID townId, int piece) {
    return prefix(townId) + piece;
  }
}
