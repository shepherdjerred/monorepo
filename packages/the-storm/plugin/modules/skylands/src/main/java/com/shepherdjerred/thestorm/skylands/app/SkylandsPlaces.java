package com.shepherdjerred.thestorm.skylands.app;

import java.util.List;

/**
 * Everything in Skylands that has a name or must not be broken.
 *
 * @param places every structure, in site order
 * @param road the main road, as boxes that hug it
 */
public record SkylandsPlaces(List<Place> places, List<Area> road) {

  public SkylandsPlaces {
    places = List.copyOf(places);
    road = List.copyOf(road);
  }

  /** What a player may do about a structure. */
  public enum Weight {
    LANDMARK,
    PLACE,
    /** Small, and stays breakable. */
    FIND
  }

  /**
   * One structure.
   *
   * @param id stable and unique: the kind and a number in site order, such as {@code
   *     great-bridge-3}
   * @param name what players call it
   * @param description what kind of thing it is, or empty when the name says so
   * @param extent how much it matters and where it is
   */
  public record Place(String id, String name, String description, Extent extent) {}

  /**
   * How much a structure matters and where it is.
   *
   * @param weight what a player may do about it
   * @param areas its boxes; a long bridge has several, so they hug it
   */
  public record Extent(Weight weight, List<Area> areas) {

    public Extent {
      areas = List.copyOf(areas);
      if (areas.isEmpty()) {
        throw new IllegalArgumentException("a place needs at least one area");
      }
    }
  }

  /** An inclusive box of blocks. */
  public record Area(Corner low, Corner high) {

    public Area {
      if (low.x() > high.x() || low.y() > high.y() || low.z() > high.z()) {
        throw new IllegalArgumentException("low " + low + " must not be past high " + high);
      }
    }

    /** True when {@code at} is in the box or at most {@code margin} blocks outside it. */
    public boolean near(Corner at, int margin) {
      return at.x() >= low.x() - margin
          && at.x() <= high.x() + margin
          && at.y() >= low.y() - margin
          && at.y() <= high.y() + margin
          && at.z() >= low.z() - margin
          && at.z() <= high.z() + margin;
    }
  }

  /** A block. */
  public record Corner(int x, int y, int z) {}
}
