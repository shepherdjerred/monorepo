package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.BitSet;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Walkable nodes clustered into regions (connected cells inside 8 by 4 by 8 chunks) with a
 * region-to-region visibility table. Perception uses the table to skip ray casts between regions
 * that can never see each other; tactics uses it to find routes an enemy cannot watch.
 */
public final class Regions {

  /** How many nodes per region are sampled when deciding visibility. */
  static final int SAMPLES_PER_REGION = 6;

  private static final int CHUNK_XZ = 8;
  private static final int CHUNK_Y = 4;

  private final int[] regionOfNode;
  private final List<Vec3> centroids;
  private final RegionPairs visibility;

  /**
   * @param regionOfNode the region of each node
   * @param centroids the mean feet position of each region
   * @param visibility bit {@code a * count + b} set when region a can see region b
   */
  public Regions(int[] regionOfNode, List<Vec3> centroids, BitSet visibility) {
    this(regionOfNode, centroids, RegionPairs.of(visibility, centroids.size()));
    if (visibility.length() > tableSize(centroids.size())) {
      throw new IllegalArgumentException("visibility table larger than region count squared");
    }
  }

  private Regions(int[] regionOfNode, List<Vec3> centroids, RegionPairs visibility) {
    this.regionOfNode = regionOfNode.clone();
    this.centroids = List.copyOf(centroids);
    this.visibility = visibility;
    var count = this.centroids.size();
    for (var region : this.regionOfNode) {
      if (region < 0 || region >= count) {
        throw new IllegalArgumentException("node region out of range: " + region);
      }
    }
    tableSize(count);
  }

  private static int tableSize(int count) {
    if ((long) count * count > Integer.MAX_VALUE) {
      throw new IllegalArgumentException("too many regions for the visibility table: " + count);
    }
    return count * count;
  }

  /**
   * Clusters {@code graph}. Which regions see which is sampled through {@code grid}, each pair when
   * it is first asked about.
   */
  public static Regions build(NavGraph graph, VoxelGrid grid) {
    var n = graph.nodeCount();
    var regionOfNode = new int[n];
    Arrays.fill(regionOfNode, -1);
    var members = new ArrayList<List<Integer>>();
    for (var seed = 0; seed < n; seed++) {
      if (regionOfNode[seed] < 0) {
        members.add(cluster(graph, regionOfNode, seed, members.size()));
      }
    }
    var centroids = new ArrayList<Vec3>(members.size());
    for (var nodes : members) {
      var sum = Vec3.ZERO;
      for (var node : nodes) {
        sum = sum.plus(graph.feet(node));
      }
      centroids.add(sum.scale(1.0 / nodes.size()));
    }
    var joined = neighbours(graph, regionOfNode, members.size());
    return new Regions(
        regionOfNode, centroids, new RegionSight(grid, samples(graph, members), joined));
  }

  /**
   * Regions joined by an edge can always see each other across the join, however the samples fell;
   * this keeps doorways between chunks from being culled.
   */
  private static BitSet neighbours(NavGraph graph, int[] regionOfNode, int count) {
    var joined = new BitSet(tableSize(count));
    for (var node = 0; node < graph.nodeCount(); node++) {
      var a = regionOfNode[node];
      for (var edge = graph.edgeStart(node); edge < graph.edgeEnd(node); edge++) {
        var b = regionOfNode[graph.edgeTarget(edge)];
        if (a != b) {
          joined.set(a * count + b);
          joined.set(b * count + a);
        }
      }
    }
    return joined;
  }

  /** Labels every node connected to {@code seed} inside its chunk with {@code region}. */
  private static List<Integer> cluster(NavGraph graph, int[] regionOfNode, int seed, int region) {
    var origin = graph.bounds().origin();
    var found = new ArrayList<Integer>();
    var key = chunkKey(graph, seed, origin);
    var queue = new ArrayDeque<Integer>();
    queue.add(seed);
    regionOfNode[seed] = region;
    while (!queue.isEmpty()) {
      var node = queue.poll();
      found.add(node);
      for (var next : graph.neighbors(node)) {
        if (regionOfNode[next] < 0 && chunkKey(graph, next, origin) == key) {
          regionOfNode[next] = region;
          queue.add(next);
        }
      }
    }
    return found;
  }

  private static long chunkKey(
      NavGraph graph, int node, com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos origin) {
    var cell = graph.cell(node);
    long cx = ((long) cell.x() - origin.x()) / CHUNK_XZ;
    long cy = ((long) cell.y() - origin.y()) / CHUNK_Y;
    long cz = ((long) cell.z() - origin.z()) / CHUNK_XZ;
    return (cx << 42) | (cy << 21) | cz;
  }

  /** The eyes that stand for each region when deciding what it can see. */
  private static List<List<Vec3>> samples(NavGraph graph, List<List<Integer>> members) {
    var eyes = new ArrayList<List<Vec3>>(members.size());
    for (var nodes : members) {
      var samples = new ArrayList<Vec3>();
      var stride = Math.max(1, nodes.size() / SAMPLES_PER_REGION);
      for (var i = 0; i < nodes.size() && samples.size() < SAMPLES_PER_REGION; i += stride) {
        samples.add(graph.feet(nodes.get(i)).plus(0, CombatantView.EYE_HEIGHT, 0));
      }
      eyes.add(samples);
    }
    return eyes;
  }

  public int count() {
    return centroids.size();
  }

  public int nodeCount() {
    return regionOfNode.length;
  }

  public int regionOf(int node) {
    return regionOfNode[node];
  }

  public Vec3 centroid(int region) {
    return centroids.get(region);
  }

  /** Whether someone in region {@code a} might see someone in region {@code b}. */
  public boolean canSee(int a, int b) {
    return visibility.canSee(a, b);
  }

  /** The fraction of {@code watchers} regions that can see {@code region}; 0 with no watchers. */
  public double exposure(int region, Collection<Integer> watchers) {
    if (watchers.isEmpty()) {
      return 0;
    }
    var seen = 0;
    for (var watcher : watchers) {
      if (canSee(watcher, region)) {
        seen++;
      }
    }
    return (double) seen / watchers.size();
  }

  /** How many regions can see each region, for ranking exposed ground. */
  public int[] watcherCounts() {
    var count = count();
    var out = new int[count];
    for (var a = 0; a < count; a++) {
      for (var b = 0; b < count; b++) {
        if (a != b && canSee(a, b)) {
          out[b]++;
        }
      }
    }
    return out;
  }

  int[] regionOfNodeArray() {
    return regionOfNode.clone();
  }

  List<Vec3> centroids() {
    return centroids;
  }

  BitSet visibility() {
    return visibility.table();
  }

  @Override
  public boolean equals(Object other) {
    return other instanceof Regions that
        && Arrays.equals(regionOfNode, that.regionOfNode)
        && centroids.equals(that.centroids)
        && visibility().equals(that.visibility());
  }

  @Override
  public int hashCode() {
    return 31 * Arrays.hashCode(regionOfNode) + centroids.hashCode();
  }

  @Override
  public String toString() {
    return "Regions[" + count() + " regions over " + regionOfNode.length + " nodes]";
  }

  /** A map from region to its member nodes, rebuilt on demand. */
  public Map<Integer, List<Integer>> membersByRegion() {
    var out = new HashMap<Integer, List<Integer>>();
    for (var node = 0; node < regionOfNode.length; node++) {
      out.computeIfAbsent(regionOfNode[node], _ -> new ArrayList<>()).add(node);
    }
    return out;
  }
}
