package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;
import com.shepherdjerred.thestorm.skylands.domain.isles.Kind.Mount;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Finds every kind of structure its islands. */
final class Hosts {
  private static final int TRIES = 9000;

  /** From this try on, a structure settles for less. */
  private static final int SMALL = 4000;

  private static final int LATE = 6000;
  private static final int ANY = 7000;

  /** Room around a village on a land where much stands already. */
  private static final int TIGHT = 4;

  /** Houses that make it worth the journey. */
  private static final int LOTS = 7;

  /**
   * Structures that stand on one piece of ground. Villages need the most room, so they go early.
   */
  private static final List<Kind> FIRST =
      List.of(Kind.INVERTED_KEEP, Kind.STORM_SPIRE, Kind.FROZEN_TITAN);

  private static final List<Kind> THEN =
      List.of(
          Kind.SUNKEN_LIBRARY,
          Kind.VILLAGE,
          Kind.ROOT_HOLLOW,
          Kind.CLOCKWORK_OBSERVATORY,
          Kind.CLOUD_MONASTERY,
          Kind.SKYPORT,
          Kind.SKYSHIP_WRECK);

  private final Draft draft;
  private final PlotPlanner plots;
  private final CoastPlanner coasts;
  private final Skyway skyway;
  private final Leviathans leviathans;

  Hosts(Draft draft, Fits fits) {
    this.draft = draft;
    plots = new PlotPlanner(draft, fits, new VillagePlanner(draft));
    coasts = new CoastPlanner(draft, fits);
    skyway = new Skyway(draft, fits);
    leviathans = new Leviathans(draft, fits);
  }

  /** Everything but the small finds. The hub has a port and a village for certain. */
  void landmarks(List<Island> base) {
    var hub = base.getFirst();
    for (var t = 0; t < 400; t++) if (coasts.place(Kind.SKYPORT, hub, 0)) break;
    draft.dice(Kind.VILLAGE);
    for (var t = 0; t < 300; t++) if (plots.place(Kind.VILLAGE, hub, gap(Kind.VILLAGE, 0))) break;
    skyway.build(base);
    for (var k : FIRST) place(k, base);
    leviathans.place(base);
    for (var k : THEN) place(k, base);
  }

  /** Small things. Kinds tied to one family have the fewest hosts, so they choose first. */
  void finds() {
    var open =
        draft.islands.stream().filter(i -> i.shape == Shape.LAND || i.shape == Shape.MESA).toList();
    Arrays.stream(Kind.values())
        .filter(Kind::find)
        .sorted(Comparator.comparingInt(Kind::choices))
        .forEach(k -> place(k, open));
  }

  /** Offers hosts in random order until the kind has enough sites. */
  void place(Kind k, List<Island> from) {
    draft.dice(k);
    var fit = from.stream().filter(i -> suits(k, i)).toList();
    if (fit.isEmpty()) return;
    for (var t = 0; t < TRIES && draft.had(k) < k.count().wanted(); t++) {
      var i = fit.get(draft.dice().nextInt(fit.size()));
      if (!offered(k, i, t)) continue;
      if (k.mount() == Mount.EDGE) coasts.place(k, i, draft.dice().nextInt(4));
      else plots.place(k, i, gap(k, t));
    }
  }

  /**
   * The ruins have few lands that are large enough, and the draw gives them one village. This adds
   * a second, on a land without one and without a landmark, whose guardians could walk over. The
   * road is there already: the village may only add to it.
   */
  void ruins() {
    var open =
        draft.lands.stream()
            .filter(i -> i.family == Family.RUINS && suits(Kind.VILLAGE, i))
            .filter(i -> draft.sites.stream().noneMatch(s -> settled(s, i)))
            .toList();
    var road = RoadPlanner.plan(draft);
    var paved = columns(road);
    draft.paved.addAll(paved);
    for (var t = 0; t < 20 * TRIES; t++) {
      var i = open.get(draft.dice().nextInt(open.size()));
      var had = i.plots.size();
      if (!plots.place(Kind.VILLAGE, i, TIGHT)) continue;
      var village = draft.sites.getLast();
      if (lots(village).size() >= LOTS && clear(village) && walkable(village) && keeps(road, paved))
        return;
      draft.sites.removeLast();
      draft.lots.remove(village);
      while (i.plots.size() > had) i.plots.removeLast();
    }
    throw new IllegalStateException("No room for a second village in the ruins");
  }

  private static Set<Long> columns(Road road) {
    var out = new HashSet<Long>();
    for (var chunk : road.slabs().keySet()) {
      for (var k = 0; k < BlockChunk.LAYER; k++) {
        var x = Grid.keyX(chunk) * 16 + k / 16;
        var z = Grid.keyZ(chunk) * 16 + k % 16;
        if (road.at(x, z) != null) out.add(Grid.key(x, z));
      }
    }
    return out;
  }

  /** Whether the road still runs where it did, and as high. */
  private boolean keeps(Road road, Set<Long> paved) {
    var now = RoadPlanner.plan(draft);
    return paved.stream()
        .allMatch(k -> {
          var old = road.at(Grid.keyX(k), Grid.keyZ(k));
          var cell = now.at(Grid.keyX(k), Grid.keyZ(k));
          return old != null && cell != null && old.half() == cell.half();
        });
  }

  private List<Villages.Lot> lots(Site village) {
    return draft.lots.getOrDefault(village, List.of());
  }

  private boolean walkable(Site village) {
    var laid = new Villages.Village(village, lots(village));
    return new Footpaths(draft.ground, new Villages(draft.noise, List.of(laid))).steep(village)
        == 0;
  }

  private static boolean settled(Site s, Island i) {
    return (s.kind() == Kind.VILLAGE || s.kind().landmark()) && s.host().equals(i);
  }

  /** Whether no other island reaches into a village or hangs low over it. */
  private boolean clear(Site village) {
    for (var dx = -Villages.RESERVE; dx <= Villages.RESERVE; dx++) {
      for (var dz = -Villages.RESERVE; dz <= Villages.RESERVE; dz++) {
        var others =
            draft.ground.column(village.x() + dx, village.z() + dz).stream()
                .filter(s -> !s.island().equals(village.host()));
        if (others.anyMatch(s -> s.bottom() < village.high() && s.top() > village.low())) {
          return false;
        }
      }
    }
    return true;
  }

  private static boolean suits(Kind k, Island i) {
    return i.r >= k.count().land()
        && k.grows(i.family)
        && Draft.ring(i) >= k.count().ring()
        && i.biomes.getFirst() != IsleBiome.MUSHROOM_FIELDS;
  }

  private boolean offered(Kind k, Island i, int t) {
    if (k == Kind.VILLAGE && t < ANY && villages(i.family) > draft.had(k) / 5) return false;
    if (PlotPlanner.lonely(k) && (i.r > (t < SMALL ? 96 : 140) || !i.plots.isEmpty())) return false;
    return !k.find() || !i.land() || draft.roll() <= i.r / 160;
  }

  /** Every family gets its share of villages. */
  private long villages(Family family) {
    return draft.sites.stream()
        .filter(s -> s.kind() == Kind.VILLAGE && s.host().family == family)
        .count();
  }

  /** Landmarks want a lot of room, but settle for less rather than go missing. */
  private static double gap(Kind k, int t) {
    if (k.landmark()) return t > LATE ? 45 : 90;
    return k.find() ? 62 : 48;
  }
}
