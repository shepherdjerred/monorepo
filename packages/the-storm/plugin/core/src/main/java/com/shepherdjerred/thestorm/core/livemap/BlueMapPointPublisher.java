package com.shepherdjerred.thestorm.core.livemap;

import com.flowpowered.math.vector.Vector3d;
import com.google.common.html.HtmlEscapers;
import com.shepherdjerred.thestorm.core.livemap.LiveMapPoints.Layer;
import com.shepherdjerred.thestorm.core.livemap.LiveMapPoints.Point;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import de.bluecolored.bluemap.api.markers.POIMarker;
import java.time.Duration;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.Consumer;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import org.bukkit.World;
import org.jspecify.annotations.Nullable;

/** The BlueMap-linked publisher, loaded after the plugin manager confirms BlueMap is installed. */
final class BlueMapPointPublisher {
  private static final Duration REFRESH = Duration.ofSeconds(5);

  private final ModuleContext context;
  private final List<Layer> layers;

  /** One list of points for each layer, in the same order. */
  private final Supplier<List<List<Point>>> source;

  private @Nullable BlueMapAPI previousApi;
  private Map<Layer, Map<BlueMapMap, List<Point>>> previousTargets = Map.of();
  private boolean stopped;

  BlueMapPointPublisher(
      ModuleContext context, List<Layer> layers, Supplier<List<List<Point>>> source) {
    this.context = context;
    this.layers = layers;
    this.source = source;
  }

  Cancellable start() {
    Consumer<BlueMapAPI> enabled =
        api ->
            context
                .scheduler()
                .runOnMainThread(() -> {
                  previousApi = null;
                  refresh(api);
                });
    BlueMapAPI.onEnable(enabled);
    var task =
        context
            .scheduler()
            .repeatOnMainThread(
                REFRESH, REFRESH, () -> BlueMapAPI.getInstance().ifPresent(this::refresh));
    return () -> {
      stopped = true;
      task.cancel();
      BlueMapAPI.unregisterListener(enabled);
      BlueMapAPI.getInstance()
          .ifPresent(api ->
              api.getMaps()
                  .forEach(map -> layers.forEach(layer -> map.getMarkerSets().remove(layer.id()))));
    };
  }

  private void refresh(BlueMapAPI api) {
    if (stopped) return;
    var worldsByName = openWorlds();
    var points = source.get();
    var targets = new HashMap<Layer, Map<BlueMapMap, List<Point>>>();
    for (var i = 0; i < layers.size(); i++) {
      targets.put(layers.get(i), byMap(api, worldsByName, points.get(i)));
    }
    var restarted = !Objects.equals(previousApi, api);
    targets.forEach((layer, markers) -> {
      if (restarted || !markers.equals(previousTargets.get(layer))) replace(api, layer, markers);
    });
    previousApi = api;
    previousTargets = Map.copyOf(targets);
  }

  private Map<String, World> openWorlds() {
    var seals = context.services().find(SealedWorlds.class);
    var worldsByName = new HashMap<String, World>();
    for (var world : context.plugin().getServer().getWorlds()) {
      if (seals.isEmpty() || !seals.orElseThrow().isSealed(world)) {
        worldsByName.put(world.getName(), world);
        worldsByName.put(world.getKey().asString(), world);
      }
    }
    return worldsByName;
  }

  private static Map<BlueMapMap, List<Point>> byMap(
      BlueMapAPI api, Map<String, World> worldsByName, List<Point> points) {
    var byWorld =
        points.stream()
            .filter(point -> worldsByName.containsKey(point.world()))
            .sorted(Comparator.comparing(Point::world).thenComparing(Point::id))
            .collect(
                Collectors.groupingBy(
                    point -> Objects.requireNonNull(worldsByName.get(point.world()))));
    var targets = new HashMap<BlueMapMap, List<Point>>();
    byWorld.forEach((world, markers) ->
        api.getWorld(world)
            .ifPresent(blue -> blue.getMaps().forEach(map -> targets.put(map, markers))));
    return targets;
  }

  /** A map with no points for {@code layer} does not get the set at all. */
  private static void replace(BlueMapAPI api, Layer layer, Map<BlueMapMap, List<Point>> targets) {
    for (var map : api.getMaps()) {
      var markers = targets.get(map);
      if (markers == null) {
        map.getMarkerSets().remove(layer.id());
      } else {
        map.getMarkerSets().put(layer.id(), markerSet(layer, markers));
      }
    }
  }

  private static MarkerSet markerSet(Layer layer, List<Point> markers) {
    var set =
        MarkerSet.builder()
            .label(layer.label())
            .toggleable(true)
            .defaultHidden(layer.hidden())
            .build();
    markers.forEach(point ->
        set.put(
            point.id(),
            POIMarker.builder()
                .label(point.label())
                .detail(HtmlEscapers.htmlEscaper().escape(point.label()))
                .position(new Vector3d(point.x(), point.y(), point.z()))
                .build()));
    return set;
  }
}
