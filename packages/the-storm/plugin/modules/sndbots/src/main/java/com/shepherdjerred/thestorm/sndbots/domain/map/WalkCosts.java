package com.shepherdjerred.thestorm.sndbots.domain.map;

import java.util.Arrays;

/**
 * {@link NavGraph#costsFrom} for many starts over one graph, several times faster. Nodes wait in
 * buckets of similar cost instead of a heap. A node taken too early is taken again when its cost
 * falls, so the order cannot change the answer: adding a cost never lowers a float and keeps two
 * floats in order, which leaves one least cost for every node whichever way it is reached.
 */
public final class WalkCosts {

  /** The span of one bucket in ticks, a little under the cost of walking a block. */
  private static final float WIDTH = 4;

  private final int[] edgeStart;
  private final int[] edgeTo;
  private final float[] edgeCost;
  private final int buckets;

  public WalkCosts(NavGraph graph) {
    var topology = graph.topology();
    edgeStart = topology.edgeStart();
    edgeTo = topology.edgeTo();
    edgeCost = graph.edgeData().cost();
    var dearest = 0f;
    for (var cost : edgeCost) dearest = Math.max(dearest, cost);
    // One lap holds everything that can wait at once: no edge reaches further ahead than this.
    buckets = (int) (dearest / WIDTH) + 3;
  }

  /** The path cost from {@code from} to every node, infinite where unreachable. */
  public float[] from(int from) {
    return new Search(from).run();
  }

  private final class Search {
    private final float[] cost = new float[edgeStart.length - 1];
    private final float[] spread = new float[edgeStart.length - 1];
    private final int[][] waiting = new int[buckets][64];
    private final int[] sizes = new int[buckets];
    private int pending;

    Search(int from) {
      Arrays.fill(cost, Float.POSITIVE_INFINITY);
      Arrays.fill(spread, Float.POSITIVE_INFINITY);
      cost[from] = 0;
      await(0, from);
    }

    float[] run() {
      for (var bucket = 0; pending > 0; bucket = (bucket + 1) % buckets) {
        // Spreading a node may add to the bucket being emptied, so its size is read every time.
        for (var at = 0; at < sizes[bucket]; at++) spread(waiting[bucket][at]);
        pending -= sizes[bucket];
        sizes[bucket] = 0;
      }
      return cost;
    }

    /** Offers the way through {@code node} to its neighbours, once for each cost it has had. */
    private void spread(int node) {
      var here = cost[node];
      if (spread[node] == here) return;
      spread[node] = here;
      for (var edge = edgeStart[node]; edge < edgeStart[node + 1]; edge++) {
        var next = edgeTo[edge];
        var through = here + edgeCost[edge];
        if (through < cost[next]) {
          cost[next] = through;
          await(through, next);
        }
      }
    }

    private void await(float key, int node) {
      var bucket = (int) ((long) (key / WIDTH) % buckets);
      var size = sizes[bucket]++;
      if (size == waiting[bucket].length)
        waiting[bucket] = Arrays.copyOf(waiting[bucket], size * 2);
      waiting[bucket][size] = node;
      pending++;
    }
  }
}
