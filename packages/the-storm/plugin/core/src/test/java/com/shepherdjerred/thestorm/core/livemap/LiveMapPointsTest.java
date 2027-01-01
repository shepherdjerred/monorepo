package com.shepherdjerred.thestorm.core.livemap;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.livemap.LiveMapPoints.Layer;
import com.shepherdjerred.thestorm.core.livemap.LiveMapPoints.Places;
import com.shepherdjerred.thestorm.core.livemap.LiveMapPoints.Point;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.api.BlueMapWorld;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.stream.IntStream;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.plugin.Plugin;
import org.bukkit.plugin.PluginManager;
import org.bukkit.plugin.java.JavaPlugin;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/** Current and old places are published as two marker sets from one read. */
final class LiveMapPointsTest {

  private static final Layer CURRENT = Layer.current("thestorm-gates", "Gates");
  private static final Layer OLD = Layer.old("gates", "Old gates");

  private final BlueMapAPI api = mock(BlueMapAPI.class);
  private final BlueMapMap home = map("home");
  private final BlueMapMap away = map("away");
  private final Set<Integer> old = new HashSet<>(Set.of(0, 1, 2, 3));
  private int reads;

  @Test
  void everyPlaceIsInExactlyOneOfTheTwoSets() {
    publishing(tick -> {
      tick.run();

      assertThat(ids(home, CURRENT)).containsExactlyInAnyOrder("4", "6", "8");
      assertThat(ids(home, OLD)).containsExactlyInAnyOrder("0", "2");
      assertThat(ids(away, CURRENT)).containsExactlyInAnyOrder("5", "7", "9");
      assertThat(ids(away, OLD)).containsExactlyInAnyOrder("1", "3");
      assertThat(reads).isEqualTo(1);
    });
  }

  @Test
  void aPlaceMovesBetweenTheSetsAndAnEmptySetGoesAway() {
    publishing(tick -> {
      tick.run();
      old.removeAll(Set.of(1, 3));
      tick.run();

      assertThat(ids(away, CURRENT)).containsExactlyInAnyOrder("1", "3", "5", "7", "9");
      assertThat(away.getMarkerSets()).doesNotContainKey(OLD.id());
      assertThat(ids(home, OLD)).containsExactlyInAnyOrder("0", "2");
    });
  }

  @Test
  void nothingIsRepublishedWhileNothingChanges() {
    publishing(tick -> {
      tick.run();
      var sets = Map.copyOf(home.getMarkerSets());
      tick.run();

      assertThat(home.getMarkerSets().get(CURRENT.id())).isSameAs(sets.get(CURRENT.id()));
      assertThat(home.getMarkerSets().get(OLD.id())).isSameAs(sets.get(OLD.id()));
    });
  }

  @Test
  void theOldSetIsGroupedByItsIdAndStartsVisibleForNow() {
    publishing(tick -> {
      tick.run();

      var set = Objects.requireNonNull(home.getMarkerSets().get("thestorm-old-gates"));
      assertThat(set.getLabel()).isEqualTo("Old gates");
      assertThat(set.isToggleable()).isTrue();
      assertThat(set.isDefaultHidden()).isFalse();
    });
  }

  /** Ten places, the even ones at home and the odd ones away. */
  private Places places() {
    reads++;
    return Places.split(
        IntStream.range(0, 10).boxed().toList(),
        old::contains,
        number ->
            Optional.of(
                new Point(
                    Integer.toString(number),
                    number % 2 == 0 ? "home" : "away",
                    number,
                    64,
                    0,
                    "P")));
  }

  private void publishing(java.util.function.Consumer<Runnable> check) {
    var context = mock(ModuleContext.class);
    var plugin = mock(JavaPlugin.class);
    var server = mock(Server.class);
    var plugins = mock(PluginManager.class);
    var services = mock(Services.class);
    var scheduler = mock(Scheduler.class);
    when(context.plugin()).thenReturn(plugin);
    when(context.services()).thenReturn(services);
    when(context.scheduler()).thenReturn(scheduler);
    when(services.find(SealedWorlds.class)).thenReturn(Optional.empty());
    when(plugin.getServer()).thenReturn(server);
    when(server.getPluginManager()).thenReturn(plugins);
    when(plugins.getPlugin("BlueMap")).thenReturn(mock(Plugin.class));
    var worlds = List.of(world("home", home), world("away", away));
    when(server.getWorlds()).thenReturn(worlds);
    when(api.getMaps()).thenReturn(List.of(home, away));
    var tick = ArgumentCaptor.forClass(Runnable.class);
    when(scheduler.repeatOnMainThread(any(), any(), tick.capture())).thenReturn(() -> {});
    try (var blue = mockStatic(BlueMapAPI.class)) {
      blue.when(BlueMapAPI::getInstance).thenReturn(Optional.of(api));
      var publisher = LiveMapPoints.start(context, CURRENT, OLD, this::places);
      check.accept(tick.getValue());
      publisher.cancel();
      assertThat(home.getMarkerSets()).isEmpty();
      assertThat(away.getMarkerSets()).isEmpty();
    }
  }

  private World world(String name, BlueMapMap map) {
    var world = mock(World.class);
    var blue = mock(BlueMapWorld.class);
    when(world.getName()).thenReturn(name);
    when(world.getKey()).thenReturn(NamespacedKey.minecraft(name));
    when(api.getWorld(world)).thenReturn(Optional.of(blue));
    when(blue.getMaps()).thenReturn(List.of(map));
    return world;
  }

  private static BlueMapMap map(String id) {
    var map = mock(BlueMapMap.class);
    Map<String, MarkerSet> sets = new HashMap<>();
    when(map.getId()).thenReturn(id);
    when(map.getMarkerSets()).thenReturn(sets);
    return map;
  }

  private static Set<String> ids(BlueMapMap map, Layer layer) {
    return Objects.requireNonNull(map.getMarkerSets().get(layer.id())).getMarkers().keySet();
  }
}
