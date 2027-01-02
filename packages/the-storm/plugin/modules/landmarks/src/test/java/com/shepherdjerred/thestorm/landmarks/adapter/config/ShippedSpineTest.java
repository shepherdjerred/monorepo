package com.shepherdjerred.thestorm.landmarks.adapter.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Crossing;
import com.shepherdjerred.thestorm.landmarks.domain.step.Way;
import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import com.shepherdjerred.thestorm.skylands.app.IslesPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Corner;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Place;
import com.shepherdjerred.thestorm.skylands.app.SkylandsSpots;
import com.shepherdjerred.thestorm.skylands.domain.isles.BlockChunk;
import com.shepherdjerred.thestorm.skylands.domain.isles.Isles;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/** The spine of every Sky Leviathan in the shipped world, which is no piece of its own. */
final class ShippedSpineTest {
  /** What one can walk through. Everything else counts as solid. */
  private static final Pattern OPEN =
      Pattern.compile("air|light\\[|lantern|grass|carpet|vine|fern|snow\\[|torch|sign|roots|chain");

  private static final UUID WALKER = new UUID(0, 1);

  private final Isles isles =
      Isles.read(
          1731,
          IslesResources.text(IslesResources.PLAN),
          IslesResources.text(IslesResources.PIECES));
  private final SkylandsSpots spots = SkylandsSpots.of(isles);
  private final Map<String, BlockChunk> chunks = new HashMap<>();

  @Test
  void everyLeviathanCanBeCrossedOnFootInsideItsBounds() {
    var crossing = crossing();
    var sites =
        IslesPlaces.of(isles).places().stream()
            .filter(place -> place.id().startsWith("sky-leviathan-"))
            .toList();
    assertThat(sites).hasSizeGreaterThan(1);
    for (var site : sites) {
      var start = one(site, Crossing.START);
      var skull = one(site, crossing.goal().spot());
      var path = path(start, skull);
      assertThat(path).as(site.id()).isNotEmpty();
      var way = new Way(spot(start), spot(skull), crossing.stretches());
      path.forEach(at -> way.step(WALKER, spot(at)));
      assertThat(way.whole(WALKER)).as(site.id()).isTrue();
      // A step or two over the ground beside the tail may lie outside.
      assertThat(path.stream().filter(at -> !inside(site, at)).count())
          .as(site.id())
          .isLessThanOrEqualTo(2);
    }
  }

  private static Crossing crossing() {
    return LandmarkFiles.load(Path.of("../../../server/owned/plugins/TheStorm"))
        .landmarks()
        .stream()
        .flatMap(landmark -> landmark.steps().stream())
        .filter(Crossing.class::isInstance)
        .map(Crossing.class::cast)
        .findFirst()
        .orElseThrow();
  }

  private Corner one(Place site, String name) {
    return spots.marks().stream()
        .filter(mark -> mark.place().equals(site.id()) && mark.name().equals(name))
        .findFirst()
        .orElseThrow()
        .at();
  }

  private static Spot spot(Corner at) {
    return new Spot(at.x() + 0.5, at.y(), at.z() + 0.5);
  }

  private static boolean inside(Place site, Corner at) {
    return site.extent().areas().stream().anyMatch(area -> area.near(at, 0));
  }

  /** The shortest way on foot: one block up or three down at a time, over gaps of one block. */
  private List<Corner> path(Corner start, Corner end) {
    var from = new HashMap<Corner, Corner>();
    from.put(start, start);
    var open = new ArrayDeque<>(List.of(start));
    while (!open.isEmpty()) {
      var at = open.remove();
      if (at.equals(end)) return back(from, at);
      for (var next : around(at)) if (from.putIfAbsent(next, at) == null) open.add(next);
    }
    return List.of();
  }

  private static List<Corner> back(Map<Corner, Corner> from, Corner end) {
    var path = new ArrayList<Corner>();
    var at = end;
    while (!at.equals(from.getOrDefault(at, at))) {
      path.add(at);
      at = from.getOrDefault(at, at);
    }
    return path;
  }

  private List<Corner> around(Corner at) {
    var out = new ArrayList<Corner>();
    for (var dx = -2; dx <= 2; dx++) {
      for (var dz = Math.abs(dx) - 2; dz <= 2 - Math.abs(dx); dz++) {
        for (var dy = 1; dy >= -3; dy--) {
          var next = new Corner(at.x() + dx, at.y() + dy, at.z() + dz);
          if (stands(next)) {
            out.add(next);
            break;
          }
        }
      }
    }
    return out;
  }

  private boolean stands(Corner at) {
    return !open(at, -1) && (open(at, 0) || slab(at)) && open(at, 1);
  }

  private boolean open(Corner at, int up) {
    return OPEN.matcher(state(at, up)).find();
  }

  private boolean slab(Corner at) {
    return state(at, 0).contains("slab[type=bottom");
  }

  private String state(Corner at, int up) {
    var cx = at.x() >> 4;
    var cz = at.z() >> 4;
    var chunk = chunks.computeIfAbsent(cx + " " + cz, _ -> isles.chunk(cx, cz));
    var block = chunk.get(at.x(), at.y() + up, at.z());
    return block == null ? "air" : block.state();
  }
}
