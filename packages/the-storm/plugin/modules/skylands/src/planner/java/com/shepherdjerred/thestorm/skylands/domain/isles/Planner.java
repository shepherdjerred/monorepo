package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.List;

/**
 * Decides where everything goes: lands, then structures, then the smaller islands around them, then
 * small finds.
 */
final class Planner {
  private Planner() {}

  static Draft plan(long seed) {
    var draft = new Draft(seed);
    var maker = new Maker(draft);
    var fits = new Fits(draft);
    var hosts = new Hosts(draft, fits);
    var chains = new Chains(draft, maker);
    var trimmings = new Trimmings(draft, maker);
    var mending = new Mending(draft, chains, hosts);

    var lands = new LandPlanner(draft, maker);
    lands.place();
    lands.deal();
    var base = List.copyOf(draft.lands);
    new Shelves(draft, maker, fits).place(base);
    hosts.landmarks(base);

    draft.dice(100);
    chains.place(base);
    draft.dice(101);
    new Scatter(draft, maker).place();
    draft.dice(102);
    mending.repair();
    draft.dice(103);
    trimmings.decorate();
    hosts.finds();
    trimmings.arches();
    mending.rescue();
    mending.prune();
    mending.part();
    // Everything else stands by now, so this moves nothing.
    draft.dice(104);
    hosts.ruins();
    return draft;
  }
}
