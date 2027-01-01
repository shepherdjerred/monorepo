package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.smooth;

import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;

/** The coast of every island. */
final class Outline {
  private final Noise noise;

  Outline(Noise noise) {
    this.noise = noise;
  }

  /** Normalised distance from an island's centre: under 1 is inside. */
  double radial(Island i, double x, double z) {
    var dx = x - i.x;
    var dz = z - i.z;
    var u = dx * i.cos + dz * i.sin;
    var v = (-dx * i.sin + dz * i.cos) * i.elong;
    var d = Math.hypot(u, v);
    if (d < .01) return 0;
    // No outline reaches past r, so the noise cannot bring a column outside it back in.
    if (d >= i.r) return d / i.r;
    var edge =
        i.land()
            ? coast(i, u / d, v / d)
                + .15 * noise.at(x / 120, z / 120, 31)
                + .06 * noise.at(x / 38, z / 38, 32)
            : edge(i, u / d, v / d) + .06 * noise.at(x / 9, z / 9, 4);
    return d / (i.r * Math.min(1, edge));
  }

  private double coast(Island i, double u, double v) {
    var s = (i.seed & 1023) * .37;
    return .74 + .2 * noise.at(u * 1.2 + s, v * 1.2 + s, 3);
  }

  /** How far a small island reaches in one direction of its own frame, as a share of r. */
  double edge(Island i, double u, double v) {
    var s = (i.seed & 1023) * .37;
    if (i.shape == Shape.SHARD) return .8 + .2 * noise.at(u * .8 + s, v * .8 + s, 3);
    var o = .76 + .24 * noise.at(u * 1.5 + s, v * 1.5 + s, 3);
    return i.shape == Shape.CRESCENT ? o * (1 - .72 * smooth((u - .2) * 1.9)) : o;
  }
}
