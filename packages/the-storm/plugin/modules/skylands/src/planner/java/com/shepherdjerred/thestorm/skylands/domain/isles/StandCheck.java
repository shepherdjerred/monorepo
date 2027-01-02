package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Villages.Lot;
import com.shepherdjerred.thestorm.skylands.domain.isles.Villages.Village;
import java.util.List;
import org.jspecify.annotations.Nullable;

/** Whether things stand on what they should. */
final class StandCheck {
  private static final int KEEP = 34;

  private final Ground ground;
  private final IslesPlan plan;
  private final List<Site> sites;
  private final Villages villages;
  private final Report out = new Report();

  private StandCheck(Isles isles) {
    ground = isles.ground();
    plan = isles.plan();
    sites = plan.built().structures().stream().map(Structure::site).toList();
    villages = new Villages(ground.noise, plan.built().villages());
  }

  static Report run(Isles isles) {
    var check = new StandCheck(isles);
    check.arches();
    check.villages();
    check.apart();
    check.keeps();
    check.ports();
    check.huts();
    return check.out;
  }

  /** Some columns of a footprint. */
  @FunctionalInterface
  private interface Column {
    boolean wrong(int dx, int dz);
  }

  /** How many columns of a box are wrong. */
  private static int count(Spot low, Spot high, Column column) {
    var n = 0;
    for (var dx = low.x(); dx <= high.x(); dx++) {
      for (var dz = low.z(); dz <= high.z(); dz++) if (column.wrong(dx, dz)) n++;
    }
    return n;
  }

  private static int around(int reach, Column column) {
    return count(new Spot(-reach, 0, -reach), new Spot(reach, 0, reach), column);
  }

  /** The ground at an offset in the structure's own frame. */
  private @Nullable Span under(Site s, int dx, int dz) {
    var at = Frame.of(s).place(dx, 0, dz);
    return ground.span(s.host(), at.x(), at.z());
  }

  private List<Site> all(Kind kind) {
    return sites.stream().filter(s -> s.kind() == kind).toList();
  }

  // ---- arches --------------------------------------------------------------------------------

  private void arches() {
    var loose = 0;
    for (var a : plan.lands().arches()) {
      if (!touches(a, a.near().island())) loose++;
      if (!touches(a, a.far().island())) loose++;
    }
    out.none("arches with a loose foot", loose);
  }

  private boolean touches(Arch a, Island i) {
    return around((int) i.r + 2, (dx, dz) -> touches(a, i, (int) i.x + dx, (int) i.z + dz)) > 0;
  }

  private boolean touches(Arch a, Island i, int x, int z) {
    var v = ground.arch(a, x, z);
    var g = v == null ? null : ground.span(i, x, z);
    return v != null && g != null && g.top() >= v.bottom() && g.bottom() <= v.top();
  }

  // ---- villages ------------------------------------------------------------------------------

  private void villages() {
    var air = 0;
    var steps = 0;
    var tilted = 0;
    for (var v : villages.all()) {
      air += around(Villages.RESERVE, (dx, dz) -> open(v.site(), dx, dz));
      steps += around(Villages.RESERVE, (dx, dz) -> steep(v.site(), dx, dz));
      for (var l : v.lots()) tilted += tilted(v, l);
    }
    out.none("village columns over open sky", air);
    out.none("village path steps higher than one block", steps);
    out.none("columns of village lots that are not dry and level", tilted);
  }

  private boolean open(Site s, int dx, int dz) {
    return Math.hypot(dx, dz) <= Villages.RESERVE
        && ground.span(s.host(), s.x() + dx, s.z() + dz) == null;
  }

  private boolean steep(Site s, int dx, int dz) {
    var x = s.x() + dx;
    var z = s.z() + dz;
    if (Math.hypot(dx, dz) > Villages.RESERVE || !villages.path(x, z)) return false;
    return steep(s.host(), new Spot(x, 0, z), new Spot(x + 1, 0, z))
        || steep(s.host(), new Spot(x, 0, z), new Spot(x, 0, z + 1));
  }

  private boolean steep(Island i, Spot a, Spot b) {
    var s = ground.span(i, a.x(), a.z());
    var o = ground.span(i, b.x(), b.z());
    if (s == null || o == null || s.wet() || o.wet() || !villages.path(b.x(), b.z())) return false;
    var rise = villages.tread(ground, o, b.x(), b.z()) - villages.tread(ground, s, a.x(), a.z());
    return Math.abs(rise) > 1;
  }

  private int tilted(Village v, Lot l) {
    return around(
        l.half(),
        (dx, dz) -> {
          var s = ground.span(v.site().host(), l.at().x() + dx, l.at().z() + dz);
          return s == null || s.wet() || s.top() != l.at().y() - 1;
        });
  }

  // ---- other structures ----------------------------------------------------------------------

  private void apart() {
    for (var a : sites) {
      for (var b : sites) {
        if (a.kind() != b.kind() || a.equals(b)) continue;
        var d = Math.hypot(a.x() - b.x(), a.z() - b.z());
        out.require(
            d >= Fits.apart(a.kind()), "Two " + a.kind().slug() + " only " + (int) d + " apart");
      }
    }
  }

  /** Nothing hides a hanging keep, its shaft fits the rock, and its gate stands level. */
  private void keeps() {
    var wrong = 0;
    for (var s : all(Kind.INVERTED_KEEP)) {
      var deep = s.y() - s.floor();
      if (deep < 24 || deep % 8 != 0) wrong++;
      wrong +=
          around(
              KEEP,
              (dx, dz) -> {
                var g = dx * dx + dz * dz > KEEP * KEEP ? null : under(s, dx, dz);
                return g != null && g.bottom() < s.floor() - 3;
              });
      wrong +=
          around(
              10,
              (dx, dz) -> {
                var g = under(s, dx, dz);
                return g == null || g.top() != s.y() - 1 || Math.abs(g.bottom() - s.floor()) > 3;
              });
    }
    out.none("wrong columns around inverted keeps", wrong);
  }

  private void ports() {
    var wrong = 0;
    for (var s : all(Kind.SKYPORT)) {
      wrong +=
          count(
              new Spot(-23, 0, -27),
              new Spot(23, 0, 0),
              (dx, dz) -> {
                var g = under(s, dx, dz);
                return g == null || g.top() != s.y() - 1 || g.top() - g.bottom() < 5;
              });
    }
    out.none("columns of a skyport that are not level", wrong);
  }

  private void huts() {
    var bare = 0;
    var banks = 0;
    for (var s : all(Kind.HERMIT_HUT)) {
      bare +=
          count(
              new Spot(-8, 0, -6),
              new Spot(8, 0, 6),
              (dx, dz) -> {
                var g = under(s, dx, dz);
                return g == null || g.wet() || g.top() != s.y() - 1;
              });
      if (bank(s)) banks++;
    }
    out.none("columns of a hut without level ground", bare);
    out.none("huts that face a bank", banks);
  }

  private boolean bank(Site s) {
    for (var far = 1; far <= 12; far++) {
      var g = under(s, 0, s.kind().radius() + far);
      if (g != null && g.top() + 1 - s.y() > 2) return true;
    }
    return false;
  }
}
