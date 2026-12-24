package com.shepherdjerred.thestorm.towns.domain.heritage;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;

/** Chunk-indexed immutable floor; a proven editing footprint wins over overlapping buffers. */
public final class HeritageIndex {
  private final List<HeritageSite> sites;
  private final Map<ChunkPos, List<HeritageSite>> chunks = new HashMap<>();
  private final Map<String, List<ChunkPos>> chunksByWorld = new HashMap<>();
  private final Map<String, Integer> footprintSizes = new HashMap<>();

  public HeritageIndex(List<HeritageSite> sites) {
    this.sites = List.copyOf(sites);
    for (var site : sites) {
      var footprint = site.footprint();
      footprintSizes.put(site.id(), footprint.size());
      for (var chunk : footprint) {
        var here = chunks.computeIfAbsent(chunk, ignored -> new ArrayList<>());
        if (here.isEmpty()) {
          chunksByWorld.computeIfAbsent(chunk.world(), ignored -> new ArrayList<>()).add(chunk);
        }
        here.add(site);
      }
    }
  }

  public List<HeritageSite> sites() {
    return sites;
  }

  /**
   * The first catalogued site whose footprint covers {@code chunk}. Rebuilding every footprint for
   * each lookup froze the server, so callers on the main thread must ask here.
   */
  public Optional<HeritageSite> firstAt(ChunkPos chunk) {
    return Optional.ofNullable(chunks.get(chunk)).map(List::getFirst);
  }

  /** Every chunk in {@code world} that some site covers, each once. */
  public List<ChunkPos> chunksIn(String world) {
    return Collections.unmodifiableList(chunksByWorld.getOrDefault(world, List.of()));
  }

  /** How many chunks {@code site}, one of this index's sites, covers. */
  public int footprintSize(HeritageSite site) {
    return Objects.requireNonNull(footprintSizes.get(site.id()), site.id());
  }

  public Land protect(
      com.shepherdjerred.thestorm.towns.domain.land.BlockPos position, Land underlying) {
    var world = position.world();
    var x = position.x();
    var y = position.y();
    var z = position.z();
    var candidates = chunks.getOrDefault(ChunkPos.ofBlock(world, x, z), List.of());
    HeritageSite first = null;
    for (var site : candidates) {
      if (!site.contains(x, y, z)) continue;
      if (first == null) first = site;
      var editors = site.editorsAt(x, z);
      if (!editors.isEmpty()) return new Land.HeritageLand(site, editors, underlying);
    }
    return first == null
        ? underlying
        : new Land.HeritageLand(first, java.util.Set.of(), underlying);
  }
}
