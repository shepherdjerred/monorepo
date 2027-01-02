package com.shepherdjerred.thestorm.sndbots.domain.map;

import java.util.Arrays;

/**
 * The edges of a graph by where they lead, laid out to be read in order: many times quicker than
 * the graph itself at telling how far everywhere is from a node, for whoever asks that often.
 */
public final class WaysIn {
  private final int[] start;
  private final int[] source;
  private final float[] cost;

  public WaysIn(NavGraph graph) {
    var nodes = graph.nodeCount();
    start = new int[nodes + 1];
    for (var edge = 0; edge < graph.edgeCount(); edge++) start[graph.edgeTarget(edge) + 1]++;
    for (var node = 0; node < nodes; node++) start[node + 1] += start[node];
    source = new int[graph.edgeCount()];
    cost = new float[graph.edgeCount()];
    var free = start.clone();
    for (var node = 0; node < nodes; node++) {
      for (var edge = graph.edgeStart(node); edge < graph.edgeEnd(node); edge++) {
        var at = free[graph.edgeTarget(edge)]++;
        source[at] = node;
        cost[at] = graph.edgeCost(edge);
      }
    }
  }

  /** How far it is from every node to {@code goal}. */
  public DistanceField to(int goal) {
    var far = new float[start.length - 1];
    Arrays.fill(far, Float.POSITIVE_INFINITY);
    far[goal] = 0;
    var open = new MinHeap(64);
    open.push(0, goal);
    while (!open.isEmpty()) {
      var key = open.peekKey();
      var node = open.pop();
      if (key > far[node]) continue;
      for (var in = start[node]; in < start[node + 1]; in++) {
        var through = key + cost[in];
        if (through < far[source[in]]) {
          far[source[in]] = through;
          open.push(through, source[in]);
        }
      }
    }
    return new DistanceField(far);
  }
}
