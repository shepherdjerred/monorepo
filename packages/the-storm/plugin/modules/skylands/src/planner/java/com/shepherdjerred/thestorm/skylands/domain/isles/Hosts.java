package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;
import com.shepherdjerred.thestorm.skylands.domain.isles.Kind.Mount;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;

/** Finds every kind of structure its islands. */
final class Hosts {
  private static final int TRIES = 9000;

  /** From this try on, a structure settles for less. */
  private static final int SMALL = 4000;

  private static final int LATE = 6000;
  private static final int ANY = 7000;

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
