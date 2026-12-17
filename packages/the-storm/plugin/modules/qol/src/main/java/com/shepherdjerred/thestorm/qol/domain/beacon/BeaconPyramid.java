package com.shepherdjerred.thestorm.qol.domain.beacon;

import java.util.OptionalInt;

/**
 * A beacon's pyramid tier, computed the way vanilla's {@code BeaconBlockEntity.updateBase} does:
 * layer {@code n} (1 to 4) sits {@code n} blocks below the beacon and spans {@code 2n + 1} by
 * {@code 2n + 1} blocks; the tier is the number of complete layers counted from the top.
 */
public final class BeaconPyramid {

  private BeaconPyramid() {}

  /** What a probed block is. */
  public enum Cell {
    /** A beacon base block. */
    BASE,
    /** Any other block. */
    OTHER,
    /** A block in a chunk that is not loaded, so the tier cannot be known. */
    UNLOADED
  }

  /** Looks at the block at an offset from the beacon. */
  @FunctionalInterface
  public interface Probe {
    /** The block {@code dx}, {@code dy}, {@code dz} away from the beacon. */
    Cell at(int dx, int dy, int dz);
  }

  /**
   * The tier from 0 to 4, or empty when a needed block is in an unloaded chunk.
   *
   * @param probe reads blocks around the beacon
   * @param layersAbove how many layers fit between the beacon and the bottom of the world
   */
  public static OptionalInt tier(Probe probe, int layersAbove) {
    var layers = Math.min(BeaconEffects.MAX_TIER, layersAbove);
    for (var layer = 1; layer <= layers; layer++) {
      // Any non-base block ends the pyramid at this layer even if another cell is unloaded, so
      // scan the whole layer before letting an unloaded cell make the tier unknown.
      var unloaded = false;
      for (var dx = -layer; dx <= layer; dx++) {
        for (var dz = -layer; dz <= layer; dz++) {
          switch (probe.at(dx, -layer, dz)) {
            case BASE -> {}
            case OTHER -> {
              return OptionalInt.of(layer - 1);
            }
            case UNLOADED -> unloaded = true;
          }
        }
      }
      if (unloaded) {
        return OptionalInt.empty();
      }
    }
    return OptionalInt.of(Math.max(0, layers));
  }
}
