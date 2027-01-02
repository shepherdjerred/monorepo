package com.shepherdjerred.thestorm.skylands.app;

import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Area;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Corner;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Extent;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Place;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Weight;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsCopy;
import com.shepherdjerred.thestorm.skylands.domain.isles.Bounds;
import com.shepherdjerred.thestorm.skylands.domain.isles.Isles;
import com.shepherdjerred.thestorm.skylands.domain.isles.Kind;
import com.shepherdjerred.thestorm.skylands.domain.isles.Sight;
import com.shepherdjerred.thestorm.skylands.domain.isles.Spot;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Names every structure. Landmarks and places have names of their own, dealt out in the order of
 * the plan; small finds are called what they are.
 */
public final class IslesPlaces {
  /** Between a kind and its name in the copy file. */
  private static final String IS = " = ";

  private final Map<Kind, List<String>> plain = names(SkylandsCopy.placesKinds());
  private final Map<Kind, List<String>> own = names(SkylandsCopy.placesNames());
  private final Map<Kind, Integer> count = new EnumMap<>(Kind.class);

  private IslesPlaces() {}

  public static SkylandsPlaces of(Isles isles) {
    var names = new IslesPlaces();
    return new SkylandsPlaces(
        isles.sights().stream().map(names::place).toList(),
        isles.road().stream().map(IslesPlaces::area).toList());
  }

  private Place place(Sight sight) {
    var kind = sight.kind();
    var n = count.merge(kind, 1, Integer::sum);
    var called = plain.getOrDefault(kind, List.of());
    if (called.size() != 1) throw new IllegalStateException("No name for any " + kind.slug());
    var what = called.getFirst();
    var names = own.get(kind);
    var name = names == null ? what : names.get((n - 1) % names.size());
    return new Place(
        kind.slug() + "-" + n,
        sight.broken() ? SkylandsCopy.placesBroken(bare(name)) : name,
        describe(kind, n, names == null ? null : what),
        new Extent(weight(kind), sight.boxes().stream().map(IslesPlaces::area).toList()));
  }

  /** The plan lists the village by the arrival first. */
  private static String describe(Kind kind, int n, @Nullable String what) {
    if (kind == Kind.VILLAGE && n == 1) return SkylandsCopy.placeHubAbout();
    if (kind == Kind.GREAT_BRIDGE) return SkylandsCopy.placesSkyway();
    return what == null ? "" : what;
  }

  /** The Long Causeway becomes The Broken Long Causeway. */
  private static String bare(String name) {
    return name.startsWith("The ") ? name.substring(4) : name;
  }

  private static Weight weight(Kind kind) {
    if (kind.landmark()) return Weight.LANDMARK;
    return kind.find() ? Weight.FIND : Weight.PLACE;
  }

  private static Area area(Bounds box) {
    return new Area(corner(box.low()), corner(box.high()));
  }

  private static Corner corner(Spot at) {
    return new Corner(at.x(), at.y(), at.z());
  }

  private static Map<Kind, List<String>> names(List<String> lines) {
    var out = new EnumMap<Kind, List<String>>(Kind.class);
    for (var line : lines) {
      var at = line.indexOf(IS);
      if (at < 0) throw new IllegalStateException("Expected kind = name: " + line);
      out.computeIfAbsent(Kind.of(line.substring(0, at)), k -> new ArrayList<>())
          .add(line.substring(at + IS.length()));
    }
    return out;
  }
}
