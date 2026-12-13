package com.shepherdjerred.thestorm.core.livemap;

import com.flowpowered.math.vector.Vector3d;
import com.google.common.html.HtmlEscapers;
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
import org.jspecify.annotations.Nullable;

/** Publishes a module's public points on rendered, unsealed worlds. Main thread only. */
public final class LiveMapPoints {
  private static final Duration REFRESH = Duration.ofSeconds(5);

  public record Point(String id, String world, double x, double y, double z, String label) {}

  private final ModuleContext context;
  private final String id;
  private final String label;
  private final Supplier<List<Point>> source;
  private @Nullable BlueMapAPI previousApi;
  private Map<BlueMapMap, List<Point>> previousTargets = Map.of();
  private boolean stopped;

  private LiveMapPoints(
      ModuleContext context, String id, String label, Supplier<List<Point>> source) {
    this.context = context;
    this.id = id;
    this.label = label;
    this.source = source;
  }

  public static Cancellable start(
      ModuleContext context, String id, String label, Supplier<List<Point>> source) {
    if (context.plugin().getServer().getPluginManager().getPlugin("BlueMap") == null) {
      return () -> {};
    }
    return new LiveMapPoints(context, id, label, source).start();
  }

  private Cancellable start() {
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
          .ifPresent(api -> api.getMaps().forEach(map -> map.getMarkerSets().remove(id)));
    };
  }

  private void refresh(BlueMapAPI api) {
    if (stopped) return;
    var server = context.plugin().getServer();
    var seals = context.services().find(SealedWorlds.class);
    var worldsByName = new HashMap<String, org.bukkit.World>();
    for (var world : server.getWorlds()) {
      if (seals.isEmpty() || !seals.orElseThrow().isSealed(world)) {
        worldsByName.put(world.getName(), world);
        worldsByName.put(world.getKey().asString(), world);
      }
    }
    var points =
        source.get().stream()
            .filter(point -> worldsByName.containsKey(point.world()))
            .sorted(Comparator.comparing(Point::world).thenComparing(Point::id))
            .toList();
    var byWorld =
        points.stream()
            .collect(
                Collectors.groupingBy(
                    point -> Objects.requireNonNull(worldsByName.get(point.world()))));
    var targets = new HashMap<BlueMapMap, List<Point>>();
    byWorld.forEach((world, markers) ->
        api.getWorld(world)
            .ifPresent(blue -> blue.getMaps().forEach(map -> targets.put(map, markers))));
    if (Objects.equals(previousApi, api) && previousTargets.equals(targets)) return;
    for (var map : api.getMaps()) {
      var markers = targets.get(map);
      if (markers == null) {
        map.getMarkerSets().remove(id);
      } else {
        var set = MarkerSet.builder().label(label).toggleable(true).build();
        markers.forEach(point ->
            set.put(
                point.id(),
                POIMarker.builder()
                    .label(point.label())
                    .detail(HtmlEscapers.htmlEscaper().escape(point.label()))
                    .position(new Vector3d(point.x(), point.y(), point.z()))
                    .build()));
        map.getMarkerSets().put(id, set);
      }
    }
    previousApi = api;
    previousTargets = Map.copyOf(targets);
  }
}
