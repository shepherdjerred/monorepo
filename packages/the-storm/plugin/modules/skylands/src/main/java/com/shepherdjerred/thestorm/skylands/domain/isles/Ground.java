package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.lerp;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.smooth;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import org.jspecify.annotations.Nullable;

/** The shape of every island and arch, as solid runs in each column. */
final class Ground {
  /** Nothing solid stands higher. */
  private static final int ROOF = 300;

  final Noise noise;
  final BiomeMap biomes;
  final Outline outline;
  final Grid<Island> islands = new Grid<>();
  final Grid<Arch> arches = new Grid<>();
  private final SmallIsle small;
  private final Mainland mainland;

  Ground(long seed) {
    noise = new Noise(seed);
    biomes = new BiomeMap(noise);
    outline = new Outline(noise);
    small = new SmallIsle(noise);
    mainland = new Mainland(noise, biomes);
  }

  void add(Island i) {
    islands.add(i, new Grid.Box(i.x - i.r, i.z - i.r, i.x + i.r, i.z + i.r));
  }

  void add(Arch a) {
    var p = a.near().island();
    var q = a.far().island();
    arches.add(
        a,
        new Grid.Box(
            Math.min(p.x, q.x) - 18,
            Math.min(p.z, q.z) - 18,
            Math.max(p.x, q.x) + 18,
            Math.max(p.z, q.z) + 18));
  }

  /** What an island fills in one column, or null. */
  @Nullable Span span(Island i, int x, int z) {
    if (Math.abs(x - i.x) > i.r + 2 || Math.abs(z - i.z) > i.r + 2) return null;
    var dock = dock(i, x, z);
    if (dock == null || dock.r() >= 1) return null;
    var plots = Levelled.of(i, x, z);
    var firm = Math.max(plots.hold(), dock.deck());
    var layer =
        i.land()
            ? mainland.layer(i, new Mainland.At(x, z, dock.r(), firm))
            : small.layer(i, x, z, dock.r());
    if (layer == null) return null;
    var column = new Column(i, x, z, layer);
    if (firm > .04) column.drain();
    column.level(plots);
    column.hang();
    column.dock(dock);
    return new Span(column.layer(), i, dock.r(), firm);
  }

  /**
   * What the docks of an island do to one column.
   *
   * @param r how near the coast the column is, with the docks' own coast counted
   * @param behind distance back from the docks' coast
   * @param deck how firmly the deck levels the column
   */
  private record Dock(double r, @Nullable Quay quay, double behind, double deck) {}

  /** Null where a dock keeps the sky open. */
  private @Nullable Dock dock(Island i, int x, int z) {
    var dock = new Dock(outline.radial(i, x + .5, z + .5), null, 0, 0);
    for (var q : i.quays) {
      if (!q.reaches(x, z)) continue;
      var next = dock(dock.r(), q, x, z);
      if (next == null) return null;
      dock = next;
    }
    return dock;
  }

  /**
   * The dock is straight; past its ends the coast swings outward, and any rock added behind it is
   * rounded off.
   */
  private @Nullable Dock dock(double r, Quay q, int x, int z) {
    var ahead = q.ahead(x, z);
    var side = q.aside(x, z);
    var back = q.depth().back();
    var rough = Math.min(1, side / 3.0) * 3 * noise.at(x / 8.0, z / 8.0, 46);
    var coast = side * .8 + side * side / 8.0 + rough;
    if (ahead > coast && ahead < 46 + (q.half() > 20 ? 20 : 0)) return null;
    var made = ahead <= -side * side / 9.0 + rough && ahead >= -back;
    var deck =
        (1 - smooth((-ahead - back + 10) / 10.0))
            * (1 - smooth(side / (q.flare() * .8)))
            * (ahead > 0 ? 1 - smooth(ahead / 8.0) : 1);
    return new Dock(
        made ? Math.min(r, .9) : r,
        q,
        (coast - ahead) / Math.hypot(1, side > 0 ? .8 + side / 4.0 : 0),
        deck);
  }

  /**
   * What the structure plots of an island do to one column. Overlapping plots share the ground
   * between them, but a level core always wins.
   *
   * @param hold how firmly the strongest plot owns it
   * @param crest how firmly the surface is levelled, and to what height
   */
  private record Levelled(double hold, @Nullable Plot plot, double crest, double level) {
    private static final Levelled NONE = new Levelled(0, null, 0, 0);

    static Levelled of(Island i, int x, int z) {
      if (i.plots.isEmpty()) return NONE;
      var hold = 0.0;
      var crest = 0.0;
      var sum = 0.0;
      var level = 0.0;
      Plot plot = null;
      for (var p : i.plots) {
        var w = p.hold(x, z);
        if (w <= 0) continue;
        if (w > hold) {
          hold = w;
          plot = p;
        }
        var v = p.crest(x, z);
        crest = Math.max(crest, v);
        var u = v / (1.00001 - v);
        sum += u;
        level += u * (p.at().y() - 1);
      }
      return new Levelled(hold, plot, crest, level / sum);
    }
  }

  /** One column while the structures reshape it. */
  private final class Column {
    private final Island i;
    private final int x;
    private final int z;
    private double top;
    private double bottom;
    private int water;

    Column(Island i, int x, int z, Span.Layer layer) {
      this.i = i;
      this.x = x;
      this.z = z;
      top = layer.top();
      bottom = layer.bottom();
      water = layer.water();
    }

    /** No water where something stands: the ground is filled up to it. */
    void drain() {
      if (water == Span.DRY) return;
      top = Math.max(top, water);
      water = Span.DRY;
    }

    void level(Levelled by) {
      var plot = by.plot();
      if (plot == null) return;
      if (by.crest() > 0) top = lerp(top, by.level(), by.crest());
      var rock = plot.at().y() - 1 - plot.rock().depth();
      bottom = lerp(bottom, Math.min(bottom, rock), by.hold());
      if (plot.hangs()) bottom = lerp(bottom, ceiling(plot), by.hold());
    }

    private double ceiling(Plot plot) {
      return plot.rock().under().orElseThrow() + 2 * noise.at(x / 9.0, z / 9.0, 6);
    }

    /**
     * Rock stays above a hanging building's roof, then slopes away from it, so nothing hides its
     * walls.
     */
    void hang() {
      for (var p : i.plots) {
        if (!p.hangs()) continue;
        var away = p.away(x, z);
        if (away >= 60) continue;
        var slope = ceiling(p) - Math.max(0, away) * .7;
        bottom = Math.max(bottom, Math.min(top - 4, slope));
      }
    }

    /** Undercut: a lip of rock at the edge that thickens inward in uneven steps, never a wall. */
    void dock(Dock by) {
      var quay = by.quay();
      if (quay == null) return;
      top = lerp(top, quay.at().y() - 1, by.deck());
      var thicker = 1.9 + .9 * noise.at(x / 11.0, z / 11.0, 6);
      var lip = 8 + 2.5 * noise.at(x / 7.0, z / 7.0, 47) + by.behind() * thicker;
      bottom = Math.max(bottom, top - lip);
      var rock = quay.at().y() - 1 - Math.min(quay.depth().rock(), lip);
      bottom = lerp(bottom, Math.min(bottom, rock), by.deck());
    }

    Span.Layer layer() {
      var ground = (int) Math.round(Math.min(ROOF, top));
      var under = (int) Math.round(Math.max(-60, bottom));
      return new Span.Layer(Math.min(ground, under), ground, water);
    }
  }

  /** What an arch fills in one column, or null. */
  @Nullable Span arch(Arch a, int x, int z) {
    var from = a.near().island();
    var to = a.far().island();
    var dx = to.x - from.x;
    var dz = to.z - from.z;
    var len = Math.hypot(dx, dz);
    var along = ((x - from.x) * dx + (z - from.z) * dz) / len;
    var side = Math.abs((x - from.x) * dz - (z - from.z) * dx) / len;
    var s0 = a.near().along();
    var s1 = a.far().along();
    var root = Math.max(s0 - along, along - s1);
    if (root > 7) return null;
    var u = Math.clamp((along - s0) / (s1 - s0), 0, 1);
    var e = Math.abs(2 * u - 1);
    // Feet flare out and run on into the island, so neither end shows a cut face.
    var flare = a.thick() * (1 + .5 * e * e + .9 * Math.pow(e, 8)) * (root > 0 ? 1 - root / 9 : 1);
    var w = flare + noise.at(x / 7.0, z / 7.0, 8);
    if (side > w) return null;
    var mid = lerp(a.near().ground(), a.far().ground(), u) + a.rise() * (1 - e * e) - 2.5;
    var h = Math.sqrt(Math.max(0, w * w - side * side)) * .9 + .8;
    var layer =
        new Span.Layer(
            (int) Math.round(mid - h), (int) Math.round(mid + Math.min(h, 2.5)), Span.DRY);
    return new Span(layer, u < .5 ? from : to, .9, 0);
  }

  /** Everything solid in one column. */
  List<Span> column(int x, int z) {
    var out = new ArrayList<Span>(2);
    for (var i : islands.at(x, z)) {
      var s = span(i, x, z);
      if (s != null) out.add(s);
    }
    for (var a : arches.at(x, z)) {
      var s = arch(a, x, z);
      if (s != null) out.add(s);
    }
    return out;
  }

  /** The highest ground in a column, or null over open sky. */
  @Nullable Span highest(int x, int z) {
    return column(x, z).stream().max(Comparator.comparingInt(Span::top)).orElse(null);
  }
}
