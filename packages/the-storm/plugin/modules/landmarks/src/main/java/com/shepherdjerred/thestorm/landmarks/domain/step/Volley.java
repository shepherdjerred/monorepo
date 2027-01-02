package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.random.RandomGenerator;

/** Chooses where lightning strikes, and who is safe from it. */
public final class Volley {
  /** Spots within this height of a player are on the same floor. */
  static final double FLOOR = 3.5;

  /** A player this near a rod is under it. */
  public static final double SHELTER = 1.8;

  private Volley() {}

  /** A player this near a spot stands where lightning can strike. */
  static final double NEAR = 3;

  /**
   * On every floor with people: right where each of them stands near a spot, so that nobody may
   * stand still, and a share of the spots.
   */
  public static List<Spot> choose(
      List<Spot> spots, List<Spot> people, double share, RandomGenerator random) {
    var chosen = new LinkedHashSet<Spot>();
    for (var who : people) {
      spots.stream()
          .filter(spot -> level(spot, who) && spot.flat(who) <= NEAR)
          .min(Comparator.comparingDouble(spot -> spot.flat(who)))
          .ifPresent(spot -> chosen.add(new Spot(who.x(), spot.y(), who.z())));
    }
    for (var spot : spots) {
      if (people.stream().anyMatch(who -> level(spot, who)) && random.nextDouble() < share) {
        chosen.add(spot);
      }
    }
    return new ArrayList<>(chosen);
  }

  private static boolean level(Spot a, Spot b) {
    return Math.abs(a.y() - b.y()) <= FLOOR;
  }

  /** Whether a player is under one of the rods. */
  public static boolean sheltered(Spot who, List<Spot> rods) {
    return rods.stream().anyMatch(rod -> level(rod, who) && rod.flat(who) <= SHELTER);
  }

  /** Whether lightning at {@code strike} reaches a player. */
  public static boolean hits(Spot strike, double radius, Spot who) {
    return level(strike, who) && strike.flat(who) <= radius;
  }
}
