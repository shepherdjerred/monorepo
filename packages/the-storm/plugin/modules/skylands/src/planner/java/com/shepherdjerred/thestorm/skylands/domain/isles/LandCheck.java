package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.Comparator;
import java.util.EnumMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/** Counts what there is, sees that it can be reached, and samples the ground all over the map. */
final class LandCheck {
  /** Distance between two sampled columns. */
  private static final int STEP = 9;

  private final Draft draft;
  private final Report out = new Report();
  private final Map<IsleBiome, Integer> area = new EnumMap<>(IsleBiome.class);
  private final Map<IsleBiome, Set<Integer>> lands = new EnumMap<>(IsleBiome.class);
  private int columns;
  private int land;
  private int stacked;
  private int wet;
  private int collisions;

  private LandCheck(Isles isles) {
    draft = Draft.of(isles);
  }

  static Report run(Isles isles) {
    var check = new LandCheck(isles);
    check.count();
    check.villages();
    check.reach();
    check.sample();
    return check.out;
  }

  private void count() {
    var loose = draft.islands.stream().filter(Hops::loose).count();
    out.fact(
        "%d lands, %d islands, %d loose rocks, %d arches, %d structures"
            .formatted(
                draft.lands.size(),
                draft.islands.size() - loose,
                loose,
                draft.arches.size(),
                draft.sites.size()));
    for (var k : Kind.values()) {
      var had = draft.had(k);
      out.fact(had + " " + k.slug());
      out.require(had >= k.count().wanted(), "Only " + had + " " + k.slug());
    }
  }

  /** Every family has a village to trade with, and another in case that one falls. */
  private void villages() {
    for (var f : Family.values()) {
      var had =
          draft.sites.stream()
              .filter(s -> s.kind() == Kind.VILLAGE && s.host().family == f)
              .count();
      out.fact(had + " villages in " + f);
      out.require(had >= 2, "Only " + had + " villages in " + f);
    }
  }

  private void reach() {
    var ok = new Hops(draft).reachable();
    out.none(
        "islands out of reach",
        draft.islands.stream().filter(i -> !Hops.loose(i) && !ok.contains(i)).count());
    out.none(
        "structures out of reach",
        draft.sites.stream().filter(s -> !ok.contains(s.host())).count());
  }

  private void sample() {
    for (var x = -Draft.LIMIT; x < Draft.LIMIT; x += STEP) {
      for (var z = -Draft.LIMIT; z < Draft.LIMIT; z += STEP) {
        if (Math.hypot(x, z) <= Draft.LIMIT) sample(x, z);
      }
    }
    out.fact(
        "land %.0f%%, stacked %.0f%% of land, liquid %.1f%%"
            .formatted(100.0 * land / columns, 100.0 * stacked / land, 100.0 * wet / land));
    out.none("columns where islands run into each other", collisions);
    var total = area.values().stream().mapToInt(Integer::intValue).sum();
    for (var b : IsleBiome.values()) {
      var share = 100.0 * area.getOrDefault(b, 0) / total;
      var on = lands.getOrDefault(b, Set.of()).size();
      out.fact("%s %.1f%% on %d lands".formatted(b.key(), share, on));
      out.require(on > 0, "No land has " + b.key());
    }
  }

  private void sample(int x, int z) {
    columns++;
    var spans =
        draft.ground.column(x, z).stream().sorted(Comparator.comparingInt(Span::bottom)).toList();
    if (spans.isEmpty()) return;
    land++;
    if (spans.stream().map(Span::island).distinct().count() > 1) stacked++;
    if (spans.stream().anyMatch(Span::wet)) wet++;
    for (var k = 1; k < spans.size(); k++)
      if (collide(spans.get(k - 1), spans.get(k))) collisions++;
    for (var s : spans) {
      var biome = draft.ground.biomes.biome(s.island(), x, z);
      area.merge(biome, 1, Integer::sum);
      if (!s.island().land()) continue;
      lands.computeIfAbsent(biome, b -> new HashSet<>()).add(s.island().id);
    }
  }

  /**
   * Arches and docks may run into an island; they are told by how near the coast they say they are.
   */
  private static boolean collide(Span low, Span high) {
    return !low.island().equals(high.island())
        && high.bottom() <= low.top()
        && low.r() != .9
        && high.r() != .9;
  }
}
