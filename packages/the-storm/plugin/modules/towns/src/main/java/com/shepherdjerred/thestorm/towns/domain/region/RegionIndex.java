package com.shepherdjerred.thestorm.towns.domain.region;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.jspecify.annotations.Nullable;

/**
 * Admin regions, looked up by chunk. Every block event asks, and Skylands alone has thousands of
 * boxes, so finding the region at a block costs one map lookup for the world, one search for the
 * chunk and a bounds check for each area there, and allocates nothing. Where regions overlap, the
 * one listed first in config wins, so a small cuboid listed before a large region carves out an
 * exception.
 */
public final class RegionIndex {

  private final List<AdminRegion> regions;
  private final Map<String, RegionChunks> worlds;

  public RegionIndex(List<AdminRegion> regions) {
    this.regions = List.copyOf(regions);
    var areas = new HashMap<String, List<RegionChunks.Owned>>();
    for (var region : this.regions) {
      for (var area : region.areas().all()) {
        areas
            .computeIfAbsent(area.world(), _ -> new ArrayList<>())
            .add(new RegionChunks.Owned(area, region));
      }
    }
    var indexed = new HashMap<String, RegionChunks>();
    areas.forEach((world, owned) -> indexed.put(world, new RegionChunks(owned)));
    this.worlds = Map.copyOf(indexed);
  }

  /** Every region, in config order. */
  public List<AdminRegion> all() {
    return regions;
  }

  public Optional<AdminRegion> byId(String id) {
    return regions.stream().filter(region -> region.id().equals(id)).findFirst();
  }

  /** The first region, in config order, containing block ({@code x}, {@code y}, {@code z}). */
  public Optional<AdminRegion> at(String world, int x, int y, int z) {
    return Optional.ofNullable(regionAt(world, x, y, z));
  }

  /** As {@link #at}, without allocating: null when no region contains the block. */
  public @Nullable AdminRegion regionAt(String world, int x, int y, int z) {
    var chunks = worlds.get(world);
    return chunks == null ? null : chunks.regionAt(world, x, y, z);
  }

  /** The first region overlapping any part of {@code chunk}. */
  public Optional<AdminRegion> overlapping(ChunkPos chunk) {
    var chunks = worlds.get(chunk.world());
    return chunks == null ? Optional.empty() : Optional.ofNullable(chunks.overlapping(chunk));
  }
}
