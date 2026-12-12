package com.shepherdjerred.thestorm.qol.adapter.bluemap;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.when;

import com.flowpowered.math.vector.Vector2i;
import com.flowpowered.math.vector.Vector3d;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.qol.app.GraveRegistry;
import com.shepherdjerred.thestorm.qol.domain.grave.Grave;
import com.shepherdjerred.thestorm.qol.domain.grave.GraveContents;
import com.shepherdjerred.thestorm.qol.domain.grave.GraveItem;
import com.shepherdjerred.thestorm.qol.domain.grave.GravePolicy;
import com.shepherdjerred.thestorm.qol.domain.grave.GravePos;
import com.shepherdjerred.thestorm.qol.domain.grave.ItemBytes;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.api.BlueMapWorld;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import de.bluecolored.bluemap.api.markers.POIMarker;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.plugin.java.JavaPlugin;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

final class BlueMapGravesTest {
  @Test
  void publicMapFollowsPersistedContentsExpiryResetAndReload() {
    var server = mock(Server.class);
    var plugin = mock(JavaPlugin.class);
    var context = mock(ModuleContext.class);
    var scheduler = mock(Scheduler.class);
    var clock = new AtomicReference<>(Instant.EPOCH);
    when(context.time()).thenReturn(clock::get);
    when(context.plugin()).thenReturn(plugin);
    when(context.scheduler()).thenReturn(scheduler);
    when(plugin.getServer()).thenReturn(server);
    var refresh = ArgumentCaptor.forClass(Runnable.class);
    when(scheduler.repeatOnMainThread(any(), any(), refresh.capture())).thenReturn(() -> {});
    var api = mock(BlueMapAPI.class);
    var frontier = mock(World.class);
    var overworld = mock(World.class);
    var frontierMap = map(api, frontier, "frontier");
    var otherMap = map(api, overworld, "world");
    when(server.getWorlds()).thenReturn(List.of(frontier, overworld));
    when(api.getMaps()).thenReturn(List.of(frontierMap, otherMap));
    var registry = new GraveRegistry();
    var policy = new GravePolicy(Duration.ofHours(2), Duration.ofDays(7));
    var grave =
        new Grave(
            UUID.randomUUID(),
            UUID.randomUUID(),
            "Alice & Bob",
            new GravePos("frontier", -3, 61, 9),
            Instant.EPOCH,
            "minecraft:air");
    var item = new GraveItem(0, OptionalInt.empty(), ItemBytes.of(new byte[] {1}));
    var full = new GraveContents(grave, List.of(item));
    try (var blue = mockStatic(BlueMapAPI.class)) {
      blue.when(BlueMapAPI::getInstance).thenReturn(Optional.of(api));
      var task = BlueMapGraves.start(context, registry, policy);
      var tick = refresh.getValue();
      tick.run();
      assertThat(frontierMap.getMarkerSets()).isEmpty();
      registry.load(List.of(full));
      tick.run();
      var marker = graves(frontierMap).get(grave.id().toString());
      assertThat(marker.getPosition()).isEqualTo(new Vector3d(-2.5, 61, 9.5));
      assertThat(marker.getLabel()).contains("Alice &amp; Bob", "-3, 61, 9");
      assertThat(((POIMarker) marker).getDetail()).contains("Alice &amp; Bob");
      assertThat(((POIMarker) marker).getStyleClasses()).contains("storm-grave");
      assertThat(((POIMarker) marker).getAnchor()).isEqualTo(new Vector2i(15, 27));
      assertThat(graves(otherMap).getMarkers()).isEmpty();
      registry.put(new GraveContents(grave, List.of()));
      tick.run();
      assertThat(graves(frontierMap).getMarkers()).isEmpty();
      registry.put(full);
      tick.run();
      assertThat(graves(frontierMap).getMarkers()).hasSize(1);
      clock.set(policy.expiresAt(grave));
      tick.run();
      assertThat(graves(frontierMap).getMarkers()).isEmpty();
      task.cancel();
      assertThat(frontierMap.getMarkerSets()).isEmpty();
      clock.set(Instant.EPOCH);
      var reloaded = BlueMapGraves.start(context, registry, policy);
      refresh.getValue().run();
      assertThat(graves(frontierMap).getMarkers()).hasSize(1);
      registry.reset(grave.owner());
      refresh.getValue().run();
      assertThat(graves(frontierMap).getMarkers()).isEmpty();
      reloaded.cancel();
    }
  }

  private static MarkerSet graves(BlueMapMap map) {
    return requireNonNull(map.getMarkerSets().get("thestorm-graves"));
  }

  private static BlueMapMap map(BlueMapAPI api, World world, String name) {
    var map = mock(BlueMapMap.class);
    var blue = mock(BlueMapWorld.class);
    when(world.getName()).thenReturn(name);
    when(api.getWorld(world)).thenReturn(Optional.of(blue));
    when(blue.getMaps()).thenReturn(List.of(map));
    when(map.getMarkerSets()).thenReturn(new HashMap<String, MarkerSet>());
    return map;
  }
}
