package com.shepherdjerred.thestorm.spells.domain.geometry;

import java.util.OptionalInt;
import java.util.function.IntFunction;

/** Reports the first ground and bedrock below a caster and any lava close beneath them. */
public final class SoundingProbe {

  public static final int LAVA_REACH = 16;

  public enum Layer {
    OPEN,
    GROUND,
    BEDROCK,
    LAVA
  }

  /** Depths in blocks, with the depth of the world floor when there is no bedrock. */
  public record Sounding(OptionalInt ground, OptionalInt bedrock, int worldFloor, boolean lava) {}

  private SoundingProbe() {}

  public static Sounding down(int feet, int bottom, IntFunction<Layer> layerAt) {
    var firstGround = OptionalInt.empty();
    var firstBedrock = OptionalInt.empty();
    var lava = false;
    for (var y = feet - 1; y >= bottom; y--) {
      var layer = layerAt.apply(y);
      var depth = feet - y;
      if (layer == Layer.BEDROCK && firstBedrock.isEmpty()) {
        firstBedrock = OptionalInt.of(depth);
      }
      if ((layer == Layer.GROUND || layer == Layer.BEDROCK) && firstGround.isEmpty()) {
        firstGround = OptionalInt.of(depth);
      }
      if (layer == Layer.LAVA && depth <= LAVA_REACH) {
        lava = true;
      }
      if (depth >= LAVA_REACH && firstBedrock.isPresent()) {
        break;
      }
    }
    return new Sounding(firstGround, firstBedrock, Math.max(0, feet - bottom), lava);
  }
}
