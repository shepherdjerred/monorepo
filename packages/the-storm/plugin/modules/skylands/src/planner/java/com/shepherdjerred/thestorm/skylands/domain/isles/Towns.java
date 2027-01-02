package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Villages.Lot;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Which building stands on each lot of a village, and who works there. */
final class Towns {
  /** Somebody waits in the middle of every square. */
  private static final Spot SQUARE = new Spot(0, 0, 7);

  private final Map<Site, List<Lot>> lots;

  /** Places in front of the workstations of each building, in its own frame. */
  private final Map<String, List<Spot>> jobs;

  /**
   * @param jobs a line for each building: its name, how many jobs, then each place
   */
  Towns(Map<Site, List<Lot>> lots, String jobs) {
    this.lots = lots;
    this.jobs = new HashMap<>();
    var in = new Words(jobs);
    while (in.more()) {
      var name = in.next();
      var places = new ArrayList<Spot>();
      for (var k = in.integer(); k > 0; k--) places.add(in.spot());
      this.jobs.put(name, places);
    }
  }

  private record Building(String name, Frame at) {}

  /**
   * The square, the hall on the large lot, one farm beside the square, then houses and cottages in
   * an order that does not repeat a trade.
   */
  private List<Building> buildings(Site s) {
    var style = s.host().family.name().toLowerCase(Locale.ROOT) + "-";
    var frame = Frame.of(s);
    var out = new ArrayList<Building>();
    out.add(new Building(style + "square-" + frame.variant(2), frame));
    var from = (int) roll(s, 20, 4);
    var farm = false;
    var houses = 0;
    var cottages = 0;
    for (var l : lots.getOrDefault(s, List.of())) {
      String part;
      if (l.half() > 6) {
        part = "hall-" + (1 + roll(s, 15, 2));
      } else if (!farm) {
        farm = true;
        part = "farm-" + (1 + roll(s, 11, 2));
      } else if (l.half() > 5) {
        part = "house-" + (1 + (from + houses++) % 4);
      } else {
        part = "cottage-" + (1 + (from + cottages++) % 4);
      }
      out.add(new Building(style + part, new Frame(l.at(), l.turn(), 0)));
    }
    return out;
  }

  private static long roll(Site s, int shift, int count) {
    return Long.remainderUnsigned(s.seed() >>> shift, count);
  }

  List<Placed> pieces(Site s) {
    return buildings(s).stream()
        .map(b -> new Placed("village/" + b.name(), b.at().at(), b.at().turn()))
        .toList();
  }

  /** Where villagers start: one at each workstation and one on the square. */
  List<Spot> people(Site s) {
    if (s.kind() != Kind.VILLAGE) return List.of();
    return buildings(s).stream()
        .flatMap(b -> {
          var square = b.at().at().equals(s.line().from());
          var places = square ? List.of(SQUARE) : jobs(b.name());
          return places.stream().map(p -> b.at().place(p.x(), p.y(), p.z()));
        })
        .toList();
  }

  private List<Spot> jobs(String building) {
    var places = jobs.get(building);
    if (places == null) throw new IllegalStateException("No jobs are listed for " + building);
    return places;
  }
}
