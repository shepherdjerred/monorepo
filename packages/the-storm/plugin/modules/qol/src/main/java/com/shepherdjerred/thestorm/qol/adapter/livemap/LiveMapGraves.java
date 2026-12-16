package com.shepherdjerred.thestorm.qol.adapter.livemap;

import com.flowpowered.math.vector.Vector2i;
import com.flowpowered.math.vector.Vector3d;
import com.google.common.html.HtmlEscapers;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.qol.app.GraveRegistry;
import com.shepherdjerred.thestorm.qol.domain.QolCopy;
import com.shepherdjerred.thestorm.qol.domain.grave.Grave;
import com.shepherdjerred.thestorm.qol.domain.grave.GravePolicy;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import de.bluecolored.bluemap.api.markers.POIMarker;
import java.time.Duration;
import java.time.Instant;
import java.util.function.Consumer;
import java.util.stream.Collectors;

/** The public Graves layer, refreshed from the hydrated registry without loading world chunks. */
public final class LiveMapGraves {
  private static final String ID = "thestorm-graves";
  private final ModuleContext context;
  private final GraveRegistry registry;
  private final GravePolicy policy;
  private long revision = -1;
  private Instant nextExpiry = Instant.MAX;
  private boolean stopped;

  private LiveMapGraves(ModuleContext context, GraveRegistry registry, GravePolicy policy) {
    this.context = context;
    this.registry = registry;
    this.policy = policy;
  }

  public static Cancellable start(
      ModuleContext context, GraveRegistry registry, GravePolicy policy) {
    var layer = new LiveMapGraves(context, registry, policy);
    Consumer<BlueMapAPI> enabled =
        api ->
            context
                .scheduler()
                .runOnMainThread(() -> {
                  layer.revision = -1;
                  layer.refresh();
                });
    BlueMapAPI.onEnable(enabled);
    var second = Duration.ofSeconds(1);
    var task = context.scheduler().repeatOnMainThread(second, second, layer::refresh);
    return () -> {
      layer.stopped = true;
      task.cancel();
      BlueMapAPI.unregisterListener(enabled);
      BlueMapAPI.getInstance()
          .ifPresent(api -> api.getMaps().forEach(map -> map.getMarkerSets().remove(ID)));
    };
  }

  private void refresh() {
    var now = context.time().instant();
    if (stopped
        || !registry.isLoaded()
        || (revision == registry.revision() && now.isBefore(nextExpiry))) return;
    BlueMapAPI.getInstance()
        .ifPresent(api -> {
          var graves = registry.visibleOnMap(policy, now);
          var byWorld =
              graves.stream().collect(Collectors.groupingBy(grave -> grave.pos().world()));
          for (var world : context.plugin().getServer().getWorlds()) {
            api.getWorld(world)
                .ifPresent(blue -> {
                  for (var map : blue.getMaps()) {
                    var set =
                        MarkerSet.builder()
                            .label(QolCopy.livemapGraveSet())
                            .toggleable(true)
                            .build();
                    byWorld
                        .getOrDefault(world.getName(), java.util.List.of())
                        .forEach(grave -> add(set, grave));
                    map.getMarkerSets().put(ID, set);
                  }
                });
          }
          revision = registry.revision();
          nextExpiry =
              graves.stream().map(policy::expiresAt).min(Instant::compareTo).orElse(Instant.MAX);
        });
  }

  private static void add(MarkerSet set, Grave grave) {
    var pos = grave.pos();
    var label = QolCopy.livemapGraveMarker(grave.ownerName(), pos.describe());
    set.put(
        grave.id().toString(),
        POIMarker.builder()
            .label(label)
            .detail(HtmlEscapers.htmlEscaper().escape(label))
            .position(new Vector3d(pos.x() + 0.5, pos.y(), pos.z() + 0.5))
            .styleClasses("storm-grave")
            .anchor(new Vector2i(15, 27))
            .build());
  }
}
