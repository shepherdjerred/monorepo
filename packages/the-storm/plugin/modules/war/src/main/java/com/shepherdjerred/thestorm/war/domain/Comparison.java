package com.shepherdjerred.thestorm.war.domain;

import java.util.ArrayList;
import java.util.List;

/**
 * Finds the blocks of a chunk that are not what they once were. It looks at every block rather than
 * keeping a list of changes, because water, falling sand and blasts change more than events tell.
 */
public final class Comparison {

  private static final int SECTION = 16;

  private Comparison() {}

  /**
   * One chunk's blocks at one moment.
   *
   * @param <T> what describes a block
   */
  public interface Blocks<T> {

    /** Whether the 16 layers of {@code section}, counted from the bottom, are all air. */
    boolean empty(int section);

    /** The block at {@code x}, {@code z} within the chunk and {@code y} in the world. */
    T at(int x, int y, int z);
  }

  /**
   * How high a world is; both are multiples of 16.
   *
   * @param min its lowest layer
   * @param max the layer above its highest
   */
  public record Heights(int min, int max) {

    public Heights {
      if (max <= min || Math.floorMod(min, SECTION) != 0 || Math.floorMod(max, SECTION) != 0) {
        throw new IllegalArgumentException("a world's height is a number of whole sections");
      }
    }

    int sections() {
      return (max - min) / SECTION;
    }
  }

  /**
   * The block at {@code x}, {@code y}, {@code z} in the world was {@code before} and is not now.
   */
  public record Change<T>(int x, int y, int z, T before) {}

  /**
   * What changed in the chunk {@code tile}, from the bottom up, so that what stands on something is
   * put back after it.
   */
  public static <T> List<Change<T>> changes(
      Tile tile, Blocks<T> before, Blocks<T> now, Heights heights) {
    var changes = new ArrayList<Change<T>>();
    for (var section = 0; section < heights.sections(); section++) {
      if (before.empty(section) && now.empty(section)) continue;
      for (var layer = 0; layer < SECTION; layer++) {
        changes.addAll(layer(tile, before, now, heights.min() + section * SECTION + layer));
      }
    }
    return changes;
  }

  private static <T> List<Change<T>> layer(Tile tile, Blocks<T> before, Blocks<T> now, int y) {
    var changes = new ArrayList<Change<T>>();
    for (var z = 0; z < SECTION; z++) {
      for (var x = 0; x < SECTION; x++) {
        var was = before.at(x, y, z);
        if (!was.equals(now.at(x, y, z))) {
          changes.add(new Change<>(tile.minBlockX() + x, y, tile.minBlockZ() + z, was));
        }
      }
    }
    return changes;
  }
}
