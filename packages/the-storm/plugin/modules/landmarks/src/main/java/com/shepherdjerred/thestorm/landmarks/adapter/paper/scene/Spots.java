package com.shepherdjerred.thestorm.landmarks.adapter.paper.scene;

import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsSpots;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** The named spots of one site, each at the middle of the floor of its block. */
public final class Spots {
  private record Placed(int part, Spot at) {}

  private final String site;
  private final Map<String, List<Placed>> byName = new LinkedHashMap<>();

  public Spots(String site, SkylandsSpots all) {
    this.site = site;
    for (var mark : all.marks()) {
      if (!mark.place().equals(site)) continue;
      byName
          .computeIfAbsent(mark.name(), _ -> new ArrayList<>())
          .add(new Placed(mark.part(), middle(mark.at())));
    }
  }

  public static Spot middle(SkylandsPlaces.Corner at) {
    return new Spot(at.x() + 0.5, at.y(), at.z() + 0.5);
  }

  public List<Spot> all(String name) {
    return byName.getOrDefault(name, List.of()).stream().map(Placed::at).toList();
  }

  /** Those in the first pieces of the building. */
  public List<Spot> low(String name, int parts) {
    return byName.getOrDefault(name, List.of()).stream()
        .filter(placed -> placed.part() < parts)
        .map(Placed::at)
        .toList();
  }

  /** Every spot whose name starts so. */
  public List<Spot> group(String prefix) {
    return byName.entrySet().stream()
        .filter(entry -> entry.getKey().startsWith(prefix))
        .flatMap(entry -> entry.getValue().stream())
        .map(Placed::at)
        .toList();
  }

  /** The only spot with this name. */
  public Spot one(String name) {
    var found = all(name);
    if (found.size() != 1) {
      throw new IllegalStateException(site + " has " + found.size() + " spots called " + name);
    }
    return found.getFirst();
  }

  /** Fails when the building has no such spot. */
  public void require(String name) {
    if (all(name).isEmpty()) throw new IllegalStateException(site + " has no spot called " + name);
  }
}
