package com.shepherdjerred.thestorm.sndbots.domain.map;

import java.util.ArrayList;
import java.util.List;
import java.util.function.IntUnaryOperator;

/**
 * Offline contraction of fluid columns to the heights a swimmer stops at; where the columns beside
 * one overlap it is always a stop, so full underwater connectivity is preserved.
 */
final class WaterTopology {
  private final GridBounds bounds;
  private final Footing footing;

  private record Span(int low, int high) {}

  WaterTopology(GridBounds bounds, Footing footing) {
    this.bounds = bounds;
    this.footing = footing;
  }

  /** The runs of water a swimmer fits in up one column, lowest first. */
  private List<Span> spans(int x, int z) {
    var spans = new ArrayList<Span>();
    var floor = bounds.origin().y();
    for (var y = floor; y < floor + bounds.sizeY(); y++) {
      if (!footing.floats(x, y, z)) continue;
      var low = y;
      while (footing.floats(x, y + 1, z)) y++;
      spans.add(new Span(low, y));
    }
    return spans;
  }

  WaterIndex index(IntUnaryOperator nodeAtCell) {
    var starts = new int[bounds.sizeX() * bounds.sizeZ() + 1];
    var low = new ArrayList<Integer>();
    var high = new ArrayList<Integer>();
    var portalStart = new ArrayList<Integer>();
    var portalNodes = new ArrayList<Integer>();
    var heights = new ArrayList<Integer>();
    portalStart.add(0);
    for (var column = 0; column < starts.length - 1; column++) {
      var x = bounds.origin().x() + column % bounds.sizeX();
      var z = bounds.origin().z() + column / bounds.sizeX();
      for (var span : spans(x, z)) {
        low.add(span.low());
        high.add(span.high());
        for (var y = span.low(); y <= span.high(); y++) {
          if (!footing.node(x, y, z)) continue;
          portalNodes.add(nodeAtCell.applyAsInt(bounds.index(x, y, z)));
          heights.add(y);
        }
        portalStart.add(portalNodes.size());
      }
      starts[column + 1] = low.size();
    }
    return new WaterIndex(
        bounds,
        starts,
        new WaterIndex.Intervals(ints(low), ints(high), ints(portalStart)),
        new WaterIndex.Portals(ints(portalNodes), ints(heights)));
  }

  private static int[] ints(List<Integer> values) {
    return values.stream().mapToInt(Integer::intValue).toArray();
  }
}
