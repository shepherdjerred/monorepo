package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Deals the variants of the authored pieces. They are numbered from 1. */
final class Variants {
  private final List<String> names;
  private final List<Site> sites;
  private final Map<Kind, Map<Site, Integer>> deals = new HashMap<>();

  Variants(Pieces pieces, List<Site> sites) {
    names = pieces.names();
    this.sites = sites;
  }

  private int count(String part) {
    var n = 0;
    while (names.contains(part + "-" + (n + 1))) n++;
    if (n == 0) throw new IllegalStateException("Nobody has built " + part);
    return n;
  }

  /** The variant of a part that belongs to one place. */
  String of(String part, Frame at) {
    return part + "-" + at.variant(count(part));
  }

  /** The one piece of a small structure. The nearest sites of a kind look different. */
  String dealt(Site s) {
    var part = s.kind().slug() + "/main";
    var deal = deals.computeIfAbsent(s.kind(), k -> deal(k, count(part)));
    return part + "-" + deal.getOrDefault(s, 1);
  }

  private Map<Site, Integer> deal(Kind kind, int count) {
    var out = new LinkedHashMap<Site, Integer>();
    for (var s : sites) {
      if (s.kind() != kind) continue;
      var near = new double[count + 1];
      out.forEach(
          (o, v) -> near[v] += 1 / (1 + Math.pow(s.x() - o.x(), 2) + Math.pow(s.z() - o.z(), 2)));
      var best = Frame.of(s).variant(count);
      for (var v = 1; v <= count; v++) if (near[v] < near[best]) best = v;
      out.put(s, best);
    }
    return out;
  }
}
