package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;
import com.shepherdjerred.thestorm.skylands.domain.isles.Villages.Lot;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.OptionalInt;
import java.util.Random;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import org.jspecify.annotations.Nullable;

/** The world while it is being planned. Every stage of the planner adds to it or changes it. */
final class Draft {
  /** Nothing stands further out. */
  static final int LIMIT = 2900;

  final long seed;
  final Ground ground;
  final Noise noise;
  final List<Island> islands = new ArrayList<>();
  final List<Island> lands = new ArrayList<>();
  final List<Arch> arches = new ArrayList<>();
  final List<Site> sites = new ArrayList<>();

  /** The lots of each village, nearest the square first. */
  final Map<Site, List<Lot>> lots = new LinkedHashMap<>();

  /** How each island came to be. */
  final Map<Island, Origin> origins = new HashMap<>();

  /** Columns of road that later sites must leave alone. Empty while nothing is fixed. */
  final Set<Long> paved = new HashSet<>();

  private final Set<Long> linked = new HashSet<>();
  private final ConcurrentMap<Island, double[]> coasts = new ConcurrentHashMap<>();
  private Random dice;

  Draft(long seed) {
    this.seed = seed;
    ground = new Ground(seed);
    noise = ground.noise;
    dice = new Random(seed * 101 + 7);
  }

  /** A finished world, to measure it with the planner's own tools. */
  static Draft of(Isles isles) {
    var plan = isles.plan();
    var draft = new Draft(plan.seed());
    draft.islands.addAll(plan.lands().islands());
    draft.lands.addAll(plan.lands().large());
    draft.arches.addAll(plan.lands().arches());
    draft.islands.forEach(draft.ground::add);
    draft.arches.forEach(draft.ground::add);
    for (var s : plan.built().structures()) draft.sites.add(s.site());
    for (var v : plan.built().villages()) draft.lots.put(v.site(), v.lots());
    return draft;
  }

  /**
   * @param parent the island it grew from
   * @param stacked above or below its parent
   */
  record Origin(Mood mood, @Nullable Island parent, boolean stacked) {}

  // ---- dice ----------------------------------------------------------------------------------

  Random dice() {
    return dice;
  }

  /**
   * Each stage and each kind rolls its own dice, so adding or changing one does not reshuffle the
   * others.
   */
  void dice(int stage) {
    dice = new Random(Noise.mix(seed * 101 + 7 + stage * 0x9E3779B97F4A7C15L));
  }

  void dice(Kind kind) {
    dice(kind.compareTo(Kind.STORM_SPIRE));
  }

  double roll() {
    return dice.nextDouble();
  }

  // ---- ground --------------------------------------------------------------------------------

  @Nullable Span span(Island i, int x, int z) {
    return ground.span(i, x, z);
  }

  @Nullable Span span(Island i, double x, double z) {
    return ground.span(i, Noise.fl(x), Noise.fl(z));
  }

  @Nullable Span span(Island i, Spot at) {
    return ground.span(i, at.x(), at.z());
  }

  /** Distance from an island's centre to its outline in one direction. */
  double reach(Island i, double dx, double dz) {
    if (i.land()) {
      var degrees = (int) Math.round(Math.atan2(dz, dx) * 360 / Math.PI);
      return coasts.computeIfAbsent(i, this::coast)[Math.floorMod(degrees, 720)];
    }
    var u = dx * i.cos + dz * i.sin;
    var v = (-dx * i.sin + dz * i.cos) * i.elong;
    var d = Math.hypot(u, v);
    return i.r * ground.outline.edge(i, u / d, v / d) / d;
  }

  /** The reach of a land in every half degree. */
  private double[] coast(Island i) {
    var out = new double[720];
    for (var k = 0; k < out.length; k++) {
      var a = k * Math.PI / 360;
      var d = i.r;
      while (d > 0 && radial(i, i.x + Math.cos(a) * d, i.z + Math.sin(a) * d) >= 1) d -= 1;
      out[k] = d;
    }
    return out;
  }

  double radial(Island i, double x, double z) {
    return ground.outline.radial(i, x, z);
  }

  /** Open sky between the coasts of two islands, along the line between their centres. */
  double coast(Island a, Island b) {
    var dx = b.x - a.x;
    var dz = b.z - a.z;
    var d = Math.hypot(dx, dz);
    return d - reach(a, dx / d, dz / d) - reach(b, -dx / d, -dz / d);
  }

  static double top(Island i) {
    return i.y + i.height + 3;
  }

  static double bottom(Island i) {
    return i.y - i.depth - 5 - (i.shape == Shape.SLAB ? i.height * .6 : 0);
  }

  /** 0 around the hub, 2 at the edge of the world. */
  static int ring(Island i) {
    var d = Math.hypot(i.x, i.z);
    if (d < 500) return 0;
    return d < 1500 ? 1 : 2;
  }

  /** Finds islands by place again, after some have gone. */
  void regrid() {
    ground.islands.clear();
    islands.forEach(ground::add);
  }

  // ---- bookkeeping ---------------------------------------------------------------------------

  static long pair(Island a, Island b) {
    return Grid.key(Math.min(a.id, b.id), Math.max(a.id, b.id));
  }

  boolean linked(Island a, Island b) {
    return linked.contains(pair(a, b));
  }

  /** Notes that a way between two lands exists. False when one was there already. */
  boolean link(Island a, Island b) {
    return linked.add(pair(a, b));
  }

  long had(Kind kind) {
    return sites.stream().filter(s -> s.kind() == kind).count();
  }

  /** Levels round ground for a structure. */
  static Plot plot(Spot at, double flat, double blend, int depth) {
    return new Plot(at, 0, new Plot.Edge(flat, blend), new Plot.Rock(depth, OptionalInt.empty()));
  }
}
