package com.shepherdjerred.thestorm.skylands.domain.isles;

import static java.util.Map.entry;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Deque;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;

/**
 * Finds where people live in the peaceful structures: dry, roofed floor that can be walked to from
 * the front.
 */
final class Folk {
  /** How many people each kind has. */
  private static final Map<Kind, Integer> MANY =
      Map.ofEntries(
          entry(Kind.SKYPORT, 5),
          entry(Kind.CLOUD_MONASTERY, 5),
          entry(Kind.HERMIT_HUT, 1),
          entry(Kind.HANGING_COTTAGE, 1),
          entry(Kind.FISHING_PIER, 1),
          entry(Kind.WINDMILL_FARM, 2),
          entry(Kind.STILT_HUT, 1),
          entry(Kind.HOT_SPRING, 2),
          entry(Kind.OVERGROWN_GREENHOUSE, 1),
          entry(Kind.GIANT_BEEHIVE, 1),
          entry(Kind.BURIED_BAZAAR, 4),
          entry(Kind.GREAT_BRIDGE, 1));

  /** Kinds that are entered from the landward side. */
  private static final Set<Kind> BEHIND =
      Set.of(Kind.SKYPORT, Kind.CLOUD_MONASTERY, Kind.HANGING_COTTAGE, Kind.FISHING_PIER);

  /** Floors that nobody built. */
  private static final Set<String> WILD =
      Set.of(
          "grass_block",
          "dirt",
          "stone",
          "sand",
          "red_sand",
          "snow_block",
          "podzol",
          "moss_block",
          "gravel",
          "deepslate",
          "ice",
          "packed_ice",
          "hay_block",
          "magma_block");

  private static final int HALL = 8;

  private final Scene scene;
  private final Site site;
  private final Kind kind;
  private final Spot at;
  private final int reach;
  private final Deque<Spot> todo = new ArrayDeque<>();
  private final Set<Spot> seen = new HashSet<>();

  private Folk(Isles isles, Site site) {
    scene = new Scene(isles);
    kind = site.kind();
    if (kind == Kind.GREAT_BRIDGE) {
      var hall = BridgeLine.hall(site);
      at = hall.at();
      reach = HALL;
      this.site =
          new Site(
              kind,
              site.lands(),
              new Site.Line(at, at),
              new Site.Stand(hall.turn(), 0, hall.seed()));
    } else {
      at = site.line().from();
      reach = kind.radius() + 1;
      this.site = site;
    }
  }

  static boolean peaceful(Site s) {
    return MANY.containsKey(s.kind()) && (s.kind() != Kind.GREAT_BRIDGE || s.floor() == 0);
  }

  /** Cells spread as far apart as the building allows. */
  static List<Spot> find(Isles isles, Site s) {
    return peaceful(s) ? new Folk(isles, s).find(MANY.getOrDefault(s.kind(), 0)) : List.of();
  }

  private List<Spot> find(int wanted) {
    enter();
    var homes = new ArrayList<Spot>();
    var porches = new ArrayList<Spot>();
    var stoops = new ArrayList<Spot>();
    while (!todo.isEmpty()) {
      var q = todo.remove();
      if (home(q)) homes.add(q);
      else if (porch(q)) porches.add(q);
      else if (stoop(q)) stoops.add(q);
      for (var side = 0; side < 4; side++) step(q, q.x() + Turn.dx(side), q.z() + Turn.dz(side));
    }
    if (homes.size() < wanted) homes.addAll(porches);
    if (homes.isEmpty()) homes.addAll(stoops);
    return homes.isEmpty() ? List.of() : spread(homes, wanted);
  }

  // ---- walking -------------------------------------------------------------------------------

  /** Starts from everywhere around the building that somebody could come from. */
  private void enter() {
    for (var dx = -reach; dx <= reach; dx++) {
      for (var dz = -reach; dz <= reach; dz++) {
        var d = Math.hypot(dx, dz);
        if (d > reach || d < reach - 3) continue;
        var ahead = dx * Turn.dx(site.turn()) + dz * Turn.dz(site.turn());
        if (!BEHIND.contains(kind) || ahead <= 0) enter(at.x() + dx, at.z() + dz);
      }
    }
  }

  private void enter(int x, int z) {
    for (var y = at.y() + 5; y >= at.y() - 4; y--) {
      if (!dry(x, y, z)) continue;
      go(new Spot(x, y, z));
      return;
    }
  }

  private boolean dry(int x, int y, int z) {
    return scene.stand(x, y, z) >= 0 && !Shapes.wet(scene.get(x, y, z));
  }

  private void go(Spot to) {
    if (seen.add(to)) todo.add(to);
  }

  /** From one cell into the column beside it. A ladder leads to every floor it passes. */
  private void step(Spot from, int x, int z) {
    if (site.away(x, z) > reach + (kind.out() > 0 ? 8 : 0)) return;
    var ladder = ladder(from);
    var feet = scene.stand(from.x(), from.y(), from.z());
    for (var dy = ladder ? 12 : 1; dy >= -3; dy--) {
      var y = from.y() + dy;
      if (y < at.y() - kind.down() - 2 || y > at.y() + kind.up() || !dry(x, y, z)) continue;
      if (scene.stand(x, y, z) - feet > 2 && !ladder) continue;
      go(new Spot(x, y, z));
      if (!ladder) return;
    }
  }

  private boolean ladder(Spot q) {
    var b = scene.get(q);
    return b != null && b.startsWith("ladder");
  }

  // ---- choosing ------------------------------------------------------------------------------

  private double away(Spot q) {
    return Math.hypot(q.x() - at.x(), q.z() - at.z());
  }

  private boolean level(Spot q) {
    return scene.level(q.x(), q.y(), q.z());
  }

  /** On how many sides somebody can walk straight on. */
  private int free(Spot q) {
    var free = 0;
    for (var d = 0; d < 4; d++) {
      if (scene.level(q.x() + Turn.dx(d), q.y(), q.z() + Turn.dz(d))) free++;
    }
    return free;
  }

  /** Level, built floor under a roof, with room to turn round. */
  private boolean home(Spot q) {
    if (!level(q) || away(q) > kind.radius() - 1 || ladder(q)) return false;
    var floor = scene.get(q.x(), q.y() - 1, q.z());
    if (floor == null || WILD.contains(Shapes.name(floor)) || free(q) < 3) return false;
    for (var y = 2; y < 14; y++) if (scene.tall(q.x(), q.y() + y, q.z()) > 0) return true;
    return false;
  }

  /** Somewhere level close to the building, for places that are mostly open air. */
  private boolean porch(Spot q) {
    if (!level(q) || away(q) > kind.radius() || Math.abs(q.y() - at.y()) > 8) return false;
    for (var d = 0; d < 4; d++) {
      var x = q.x() + Turn.dx(d);
      var z = q.z() + Turn.dz(d);
      if (scene.stand(x, q.y(), z) < 0 || Shapes.wet(scene.get(x, q.y() - 1, z))) return false;
    }
    return true;
  }

  /** Last choice, on rough ground: any dry cell close by that can be left on two sides. */
  private boolean stoop(Spot q) {
    return level(q)
        && away(q) <= kind.radius() + 2
        && Math.abs(q.y() - at.y()) <= 8
        && scene.get(q) == null
        && free(q) >= 2;
  }

  private List<Spot> spread(List<Spot> homes, int wanted) {
    homes.sort(
        Comparator.comparingInt(Spot::y).thenComparingInt(Spot::x).thenComparingInt(Spot::z));
    var out = new ArrayList<Spot>();
    out.add(homes.get(new Random(site.seed() ^ 0x51).nextInt(homes.size())));
    while (out.size() < wanted) {
      var best = out.getFirst();
      var far = 5.0;
      for (var q : homes) {
        var near = out.stream().mapToDouble(o -> apart(q, o)).min().orElse(0);
        if (near > far) {
          far = near;
          best = q;
        }
      }
      if (far == 5) break;
      out.add(best);
    }
    return out;
  }

  /** Floors count as well as distance. */
  private static double apart(Spot a, Spot b) {
    return Math.hypot(a.x() - b.x(), a.z() - b.z()) + 2 * Math.abs(a.y() - b.y());
  }
}
