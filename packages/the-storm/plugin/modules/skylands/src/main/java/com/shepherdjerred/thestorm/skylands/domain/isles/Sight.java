package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.List;

/**
 * A structure as the rest of the plugin sees it.
 *
 * @param broken a bridge that does not reach the other side
 * @param boxes the space it takes up
 */
public record Sight(Kind kind, boolean broken, List<Bounds> boxes) {
  /** A village sits on a level floor; its roofs are lower than this. */
  private static final int ROOFS = 26;

  /** Cellars, wells and the filled ground under the square. */
  private static final int CELLARS = 8;

  public Sight {
    boxes = List.copyOf(boxes);
  }

  static Sight of(Structure s) {
    var site = s.site();
    var all = new ArrayList<Bounds>();
    if (site.kind() == Kind.VILLAGE) all.add(village(site));
    if (s.shaped() != null) all.addAll(s.shaped().boxes());
    s.stamps().forEach(stamp -> all.add(stamp.bounds()));
    var out = new ArrayList<Bounds>();
    for (var box : all) {
      if (out.stream().noneMatch(o -> o.holds(box))) out.add(box);
    }
    return new Sight(site.kind(), site.kind() == Kind.GREAT_BRIDGE && site.floor() != 0, out);
  }

  /** The whole village, with its paths and gardens. */
  private static Bounds village(Site s) {
    var wide = Villages.RESERVE;
    return new Bounds(
        new Spot(s.x() - wide, s.y() - CELLARS, s.z() - wide),
        new Spot(s.x() + wide, s.y() + ROOFS, s.z() + wide));
  }
}
