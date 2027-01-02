package com.shepherdjerred.thestorm.skylands.app;

import java.util.List;

/**
 * Everything in Skylands that has a name or must not be broken.
 *
 * @param road the Great Skyway on land, in boxes of at most 16 by 16 columns
 */
public record SkylandsPlaces(List<Place> places, List<Area> road) {
  public SkylandsPlaces {
    places = List.copyOf(places);
    road = List.copyOf(road);
  }

  /** How much a place matters. Finds are small and stay breakable. */
  public enum Weight {
    LANDMARK,
    PLACE,
    FIND
  }

  /**
   * One structure.
   *
   * @param id stays the same as long as the world does, such as {@code great-bridge-3}
   * @param description what kind of thing it is, or empty when the name says so
   */
  public record Place(String id, String name, String description, Extent extent) {}

  /**
   * What it is worth and the room it takes.
   *
   * @param areas boxes that hug it, which may overlap
   */
  public record Extent(Weight weight, List<Area> areas) {
    public Extent {
      areas = List.copyOf(areas);
    }
  }

  /** An inclusive box of blocks. */
  public record Area(Corner low, Corner high) {}

  public record Corner(int x, int y, int z) {}
}
