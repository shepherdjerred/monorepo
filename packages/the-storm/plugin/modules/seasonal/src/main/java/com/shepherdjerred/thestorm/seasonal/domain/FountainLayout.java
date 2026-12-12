package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.HashSet;
import java.util.List;

/** Two reviewed snapshots of the same prism, encoded with x moving fastest, then z, then y. */
public record FountainLayout(
    String world,
    Point first,
    Point last,
    List<String> palette,
    List<Integer> fountain,
    List<Integer> lantern) {

  public FountainLayout {
    var volume =
        width(first.x(), last.x()) * width(first.y(), last.y()) * width(first.z(), last.z());
    palette = List.copyOf(palette);
    fountain = List.copyOf(fountain);
    lantern = List.copyOf(lantern);
    if (world.isBlank()
        || palette.isEmpty()
        || new HashSet<>(palette).size() != palette.size()
        || fountain.size() != volume
        || lantern.size() != volume
        || fountain.equals(lantern)) {
      throw new IllegalArgumentException("invalid seasonal fountain snapshot");
    }
    var paletteSize = palette.size();
    if (invalidIndices(fountain, paletteSize) || invalidIndices(lantern, paletteSize)) {
      throw new IllegalArgumentException("seasonal fountain snapshot has an unknown block index");
    }
  }

  private static int width(int first, int last) {
    var width = (long) last - first + 1;
    if (width < 1 || width > 32) {
      throw new IllegalArgumentException("seasonal fountain snapshot dimension must be 1–32");
    }
    return (int) width;
  }

  private static boolean invalidIndices(List<Integer> indices, int paletteSize) {
    return indices.stream().anyMatch(index -> index < 0 || index >= paletteSize);
  }

  public record Point(int x, int y, int z) {}
}
