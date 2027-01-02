package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.PlanWriter.Entry;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.IntStream;
import org.jspecify.annotations.Nullable;

/** Plans a whole world and writes it down. */
public final class PlanText {
  /** Two processors may round the last digit of a decimal differently. */
  private static final double ROUNDING = 1e-9;

  private static final Pattern FRACTION = Pattern.compile("-?\\d+\\.\\d+(?:E-?\\d+)?");

  private PlanText() {}

  /** The first place where two plans tell of different worlds, or null when they do not. */
  public static @Nullable String difference(String a, String b) {
    var left = new Words(a);
    var right = new Words(b);
    var last = "";
    while (left.more() && right.more()) {
      var x = left.next();
      var y = right.next();
      if (!same(x, y)) return x + " instead of " + y + " after " + last;
      last = x;
    }
    return left.more() || right.more() ? "One goes on after " + last : null;
  }

  private static boolean same(String a, String b) {
    if (a.equals(b)) return true;
    if (!FRACTION.matcher(a).matches() || !FRACTION.matcher(b).matches()) return false;
    var x = Double.parseDouble(a);
    var y = Double.parseDouble(b);
    return Math.abs(x - y) <= ROUNDING * Math.max(1, Math.abs(x));
  }

  /**
   * The text of a new plan.
   *
   * @param pieces the packed structures
   * @param jobs where villagers work in each building
   */
  public static String plan(long seed, String pieces, String jobs) {
    var draft = Planner.plan(seed);
    var road = RoadPlanner.plan(draft);
    var towns = new Towns(draft.lots, jobs);
    var variants = new Variants(Pieces.read(new Words(pieces)), draft.sites);
    var assembly = new Assembly(variants, draft.sites, towns);
    var empty = draft.sites.parallelStream().map(s -> blocks(draft, s)).toList();
    var built =
        IntStream.range(0, draft.sites.size())
            .mapToObj(k -> {
              var s = draft.sites.get(k);
              var work = new Entry.Work(assembly.pieces(s), towns.people(s));
              return new Entry(s, draft.lots.getOrDefault(s, List.of()), work, empty.get(k));
            })
            .toList();

    // People look for a home in the finished world, so it has to be built before they move in.
    // Only there do the walls of the gatehouses throw their shadows, too.
    var isles = Isles.read(seed, PlanWriter.write(draft, built, road), pieces);
    var settled =
        IntStream.range(0, built.size())
            .parallel()
            .mapToObj(k -> settle(isles, lit(isles, built.get(k), k)))
            .toList();
    return PlanWriter.write(draft, settled, road);
  }

  private static Map<Long, String> blocks(Draft draft, Site s) {
    return switch (s.kind()) {
      case SKY_LEVIATHAN -> Leviathan.build(draft.ground, s).cells();
      case GREAT_BRIDGE -> Bridge.build(draft.ground, s).cells();
      case GIANT_BEANSTALK -> Beanstalk.build(draft.ground, s).cells();
      default -> Map.of();
    };
  }

  /**
   * Hides lights where monsters could spawn on a bridge, leviathan or beanstalk.
   *
   * @param k its place in the plan
   */
  private static Entry lit(Isles isles, Entry e, int k) {
    if (e.cells().isEmpty()) return e;
    var cells = new HashMap<>(e.cells());
    var lights = SpanBlocks.lights(isles, isles.plan().built().structures().get(k));
    for (var at : lights) cells.put(at, Shapes.LIGHT);
    return new Entry(e.site(), e.lots(), e.work(), Map.copyOf(cells));
  }

  private static Entry settle(Isles isles, Entry e) {
    if (!Folk.peaceful(e.site())) return e;
    var work = new Entry.Work(e.work().pieces(), Folk.find(isles, e.site()));
    return new Entry(e.site(), e.lots(), work, e.cells());
  }
}
