package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * A place that the main road must reach.
 *
 * @param at where somebody's feet are
 */
record RoadEnd(Spot at, Site site) {
  private static final int BEHIND = 13;

  /** Every end, by the island it is on. Islands without a bridge have no road. */
  static Map<Island, List<RoadEnd>> all(List<Site> sites) {
    var out = new LinkedHashMap<Island, List<RoadEnd>>();
    for (var s : sites) {
      var other = s.other();
      if (s.kind() != Kind.GREAT_BRIDGE || s.floor() != 0 || other == null) continue;
      out.computeIfAbsent(s.host(), k -> new ArrayList<>()).add(gate(s, false));
      out.computeIfAbsent(other, k -> new ArrayList<>()).add(gate(s, true));
    }
    out.forEach((island, ends) -> {
      for (var s : sites) {
        var door = s.kind() == Kind.VILLAGE || s.kind() == Kind.SKYPORT;
        if (door && s.host().equals(island)) ends.add(door(s));
      }
    });
    return out;
  }

  /** Where the road leaves a gatehouse, on the landward side. */
  private static RoadEnd gate(Site s, boolean far) {
    return new RoadEnd(Frame.gate(s, far).ahead(-BEHIND), s);
  }

  /** The front of a village square, or the landward side of a port. */
  private static RoadEnd door(Site s) {
    var port = s.kind() == Kind.SKYPORT;
    var ahead = port ? -(s.kind().radius() + 2) : Villages.SQUARE - 2;
    return new RoadEnd(Frame.of(s).ahead(ahead), s);
  }

  double away(int x, int z) {
    return Math.hypot(x - at.x(), z - at.z());
  }
}
