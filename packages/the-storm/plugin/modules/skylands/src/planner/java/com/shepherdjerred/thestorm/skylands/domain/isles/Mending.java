package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Draft.Origin;
import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.jspecify.annotations.Nullable;

/** Sees to it that everything can be reached, and takes away what cannot. */
final class Mending {
  private static final int CHAINS = 24;
  private static final int PASSES = 4;

  private final Draft draft;
  private final Chains chains;
  private final Hosts hosts;
  private final Hops hops;

  Mending(Draft draft, Chains chains, Hosts hosts) {
    this.draft = draft;
    this.chains = chains;
    this.hosts = hosts;
    hops = new Hops(draft);
  }

  // ---- lands ---------------------------------------------------------------------------------

  /**
   * Links stranded lands to the nearest connected one, then drops the islands nobody could reach.
   * One broken chain can strand half the world, so this mends the shortest gap and looks again.
   */
  void repair() {
    var tried = new HashSet<Long>();
    var ok = hops.reachable();
    for (var pass = 0; pass < CHAINS; pass++) {
      var gap = gap(ok, tried);
      if (gap == null) break;
      tried.add(Draft.pair(gap.from(), gap.to()));
      chains.chain(gap.from(), gap.to());
      ok = hops.reachable();
    }
    keep(ok);
  }

  private record Gap(Island from, Island to) {}

  /** The narrowest gap between a land that can be reached and one that cannot. */
  private @Nullable Gap gap(Set<Island> ok, Set<Long> tried) {
    Gap best = null;
    var near = 1e9;
    for (var l : draft.lands) {
      if (ok.contains(l)) continue;
      for (var o : draft.lands) {
        if (!ok.contains(o) || tried.contains(Draft.pair(l, o))) continue;
        var q = draft.coast(l, o) + Math.abs(l.y - o.y);
        if (q < near) {
          near = q;
          best = new Gap(o, l);
        }
      }
    }
    return best;
  }

  /** Drops every other island and numbers the rest again. */
  private void keep(Set<Island> ok) {
    draft.islands.retainAll(ok);
    draft.lands.retainAll(ok);
    draft.sites.removeIf(s -> !ok.contains(s.host()));
    draft.lots.keySet().retainAll(draft.sites);
    draft.origins.keySet().retainAll(ok);
    draft.origins.replaceAll((i, o) -> {
      var parent = o.parent();
      return parent == null || ok.contains(parent) ? o : new Origin(o.mood(), null, o.stacked());
    });
    for (var k = 0; k < draft.islands.size(); k++) draft.islands.get(k).id = k;
    draft.regrid();
  }

  // ---- structures ----------------------------------------------------------------------------

  /** Moves small finds off any island that the structures have cut off. */
  void rescue() {
    for (var pass = 0; pass < PASSES; pass++) {
      var ok = hops.reachable();
      var lost =
          draft.sites.stream().filter(s -> s.kind().find() && !ok.contains(s.host())).toList();
      if (lost.isEmpty()) return;
      lost.forEach(Mending::clear);
      draft.sites.removeAll(lost);
      var open =
          draft.islands.stream()
              .filter(i -> (i.land() || i.shape == Shape.MESA) && ok.contains(i))
              .toList();
      lost.stream().map(Site::kind).distinct().forEach(k -> hosts.place(k, open));
    }
  }

  private static void clear(Site s) {
    s.host().plots.removeIf(p -> p.at().x() == s.x() && p.at().z() == s.z());
    s.host().quays.removeIf(q -> q.at().x() == s.x() && q.at().z() == s.z());
  }

  /** Structures reshape some coasts, so this drops any empty island that they left out of reach. */
  void prune() {
    for (var pass = 0; pass < PASSES; pass++) {
      var ok = hops.reachable();
      var used = used();
      var gone =
          draft.islands.stream()
              .filter(i -> !Hops.loose(i) && !i.land() && !ok.contains(i) && !used.contains(i))
              .toList();
      if (gone.isEmpty()) return;
      drop(gone);
    }
  }

  private Set<Island> used() {
    var used = new HashSet<Island>();
    for (var s : draft.sites) {
      used.add(s.host());
      var other = s.other();
      if (other != null) used.add(other);
    }
    for (var a : draft.arches) used.addAll(List.of(a.near().island(), a.far().island()));
    return used;
  }

  private void drop(Collection<Island> gone) {
    draft.islands.removeAll(Set.copyOf(gone));
    draft.regrid();
  }

  // ---- loose rocks ---------------------------------------------------------------------------

  /** Drops loose rocks that ended up inside another island. */
  void part() {
    var gone = new HashSet<Island>();
    for (var i : draft.islands) {
      if (!Hops.loose(i)) continue;
      for (var o : beside(i)) {
        if (!o.equals(i) && !gone.contains(o) && meets(i, o)) {
          gone.add(i);
          break;
        }
      }
    }
    drop(gone);
  }

  private Set<Island> beside(Island i) {
    var out = new HashSet<Island>();
    for (var gx = Grid.square(i.x - i.r); gx <= Grid.square(i.x + i.r); gx++) {
      for (var gz = Grid.square(i.z - i.r); gz <= Grid.square(i.z + i.r); gz++) {
        out.addAll(draft.ground.islands.in(gx, gz));
      }
    }
    return out;
  }

  private boolean meets(Island i, Island o) {
    if (Math.hypot(o.x - i.x, o.z - i.z) > o.r + i.r
        || Draft.bottom(o) > Draft.top(i) + 45
        || Draft.bottom(i) > Draft.top(o) + 12) return false;
    for (var x = Noise.fl(i.x - i.r); x <= i.x + i.r; x++) {
      for (var z = Noise.fl(i.z - i.r); z <= i.z + i.r; z++) {
        var a = draft.span(i, x, z);
        var b = a == null ? null : draft.span(o, x, z);
        if (a != null && b != null && a.bottom() <= b.top() + 1 && b.bottom() <= a.top() + 1)
          return true;
      }
    }
    return false;
  }
}
