package com.shepherdjerred.thestorm.skylands.app;

import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Corner;
import com.shepherdjerred.thestorm.skylands.domain.isles.Isles;
import java.util.List;

/**
 * The named cells of every Skylands structure: where an event happens in it, and its containers.
 *
 * @param marks in the order of the plan
 */
public record SkylandsSpots(List<Mark> marks) {

  /** The names of containers, whoever made the structure. */
  public static final List<String> CONTAINERS = List.of("vault", "chest", "barrel");

  public SkylandsSpots {
    marks = List.copyOf(marks);
  }

  /**
   * One named cell.
   *
   * @param place the id of its place in {@link SkylandsPlaces}
   * @param part which piece of the structure holds it, upward in a tower
   */
  public record Mark(String place, int part, String name, Corner at) {}

  public static SkylandsSpots of(Isles isles) {
    return new SkylandsSpots(
        isles.marks().stream()
            .map(mark ->
                new Mark(
                    mark.site().id(),
                    mark.part(),
                    mark.name(),
                    new Corner(mark.at().x(), mark.at().y(), mark.at().z())))
            .toList());
  }
}
