package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;

/** Which places of a map have no way between them, not even one that only goes down. */
public final class Islands {
  /** How far from where a body stands its ground on the map may be. */
  private static final int SNAP = 1;

  private final NavGraph graph;
  private final int[] parent;

  public Islands(NavGraph graph) {
    this.graph = graph;
    parent = new int[graph.nodeCount()];
    for (var node = 0; node < parent.length; node++) parent[node] = node;
    for (var node = 0; node < parent.length; node++)
      for (var edge = graph.edgeStart(node); edge < graph.edgeEnd(node); edge++)
        parent[root(node)] = root(graph.edgeTarget(edge));
    for (var node = 0; node < parent.length; node++) parent[node] = root(node);
  }

  private int root(int node) {
    var at = node;
    while (parent[at] != at) {
      parent[at] = parent[parent[at]];
      at = parent[at];
    }
    return at;
  }

  /** Whether the map knows both places, and knows no way between them. */
  public boolean apart(Vec3 from, Vec3 to) {
    var here = graph.nearestNodeWithin(from, SNAP);
    var there = graph.nearestNodeWithin(to, SNAP);
    return here.isPresent()
        && there.isPresent()
        && parent[here.getAsInt()] != parent[there.getAsInt()];
  }
}
