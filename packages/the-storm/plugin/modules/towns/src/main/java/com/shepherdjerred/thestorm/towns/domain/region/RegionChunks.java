package com.shepherdjerred.thestorm.towns.domain.region;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.TreeMap;
import org.jspecify.annotations.Nullable;

/**
 * One world's areas in config order, and which of them overlap each chunk. Areas are known by their
 * place in that order, so the smallest number is always the one that wins. An area too wide to list
 * chunk by chunk is checked for every block instead.
 */
final class RegionChunks {

  /** Areas over more chunks than this are not listed by chunk. */
  static final long WIDE = 4096;

  private static final int NONE = Integer.MAX_VALUE;
  private static final int[] NOTHING = {};

  /** An area and the region it is part of. */
  record Owned(Area area, AdminRegion region) {}

  private final Owned[] areas;
  private final int[] wide;

  /** Chunk keys in rising order, and for each the areas overlapping it, in rising order. */
  private final long[] chunks;

  private final int[][] byChunk;

  RegionChunks(List<Owned> owned) {
    this.areas = owned.toArray(Owned[]::new);
    var everywhere = new ArrayList<Integer>();
    var listed = new TreeMap<Long, List<Integer>>();
    for (var i = 0; i < areas.length; i++) {
      var area = areas[i].area();
      if (area.footprintSize() > WIDE) {
        everywhere.add(i);
        continue;
      }
      for (var chunk : area.footprint()) {
        listed.computeIfAbsent(chunk.key(), _ -> new ArrayList<>()).add(i);
      }
    }
    this.wide = numbers(everywhere);
    this.chunks = listed.keySet().stream().mapToLong(Long::longValue).toArray();
    this.byChunk = listed.values().stream().map(RegionChunks::numbers).toArray(int[][]::new);
  }

  private static int[] numbers(List<Integer> list) {
    return list.stream().mapToInt(Integer::intValue).toArray();
  }

  @Nullable AdminRegion regionAt(String world, int x, int y, int z) {
    var first = NONE;
    for (var candidate : near(ChunkPos.key(x >> 4, z >> 4))) {
      if (areas[candidate].area().contains(world, x, y, z)) {
        first = candidate;
        break;
      }
    }
    for (var candidate : wide) {
      if (candidate < first && areas[candidate].area().contains(world, x, y, z)) {
        first = candidate;
      }
    }
    return region(first);
  }

  @Nullable AdminRegion overlapping(ChunkPos chunk) {
    var near = near(chunk.key());
    var first = near.length == 0 ? NONE : near[0];
    for (var candidate : wide) {
      if (candidate < first && areas[candidate].area().footprintContains(chunk)) {
        first = candidate;
      }
    }
    return region(first);
  }

  private int[] near(long chunk) {
    var found = Arrays.binarySearch(chunks, chunk);
    return found < 0 ? NOTHING : byChunk[found];
  }

  private @Nullable AdminRegion region(int area) {
    return area == NONE ? null : areas[area].region();
  }
}
