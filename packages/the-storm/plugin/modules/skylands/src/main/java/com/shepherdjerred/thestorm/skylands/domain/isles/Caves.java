package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.lerp;

import org.jspecify.annotations.Nullable;

/** Cuts tunnels and hollows through thick rock. */
final class Caves {
  /** Rock must be thicker than this to hold a cave. */
  private static final int THICK = 24;

  /** Rock left above, below and around a cave. */
  private static final int SHELL = 6;

  /** Half the width of a tunnel, in noise. */
  private static final double TUNNEL = .105;

  private static final int NONE = 999;

  private final Noise noise;

  Caves(Noise noise) {
    this.noise = noise;
  }

  /**
   * Noise sampled every four blocks and blended in between, which keeps this cheap and the tunnels
   * smooth.
   */
  private final class Field {
    private final double[] values;
    private final int base;

    Field(Patch patch, Patch.Reach reach, Scale scale) {
      base = Math.floorDiv(reach.low(), 4) * 4;
      var layers = (reach.high() - base) / 4 + 2;
      values = new double[layers * 25];
      for (var k = 0; k < values.length; k++) {
        var x = patch.x(k % 25 % 5 * 4);
        var z = patch.z(k % 25 / 5 * 4);
        var y = base + k / 25 * 4;
        values[k] = noise.at(x / scale.wide(), y / scale.tall(), z / scale.wide(), scale.salt());
      }
    }

    double at(int dx, int y, int dz) {
      var ix = dx >> 2;
      var iz = dz >> 2;
      var tx = dx / 4.0 - ix;
      var tz = dz / 4.0 - iz;
      var up = (y - base) / 4.0;
      var layer = (int) up;
      var k = layer * 25 + iz * 5 + ix;
      return lerp(level(k, tx, tz), level(k + 25, tx, tz), up - layer);
    }

    private double level(int k, double tx, double tz) {
      return lerp(lerp(values[k], values[k + 1], tx), lerp(values[k + 5], values[k + 6], tx), tz);
    }
  }

  private record Scale(double wide, double tall, int salt) {}

  void cut(Patch patch) {
    var reach = patch.reach(THICK);
    if (reach == null) return;
    var first = new Field(patch, reach, new Scale(46.0, 30.0, 71));
    var second = new Field(patch, reach, new Scale(46.0, 30.0, 72));
    var hollow = new Field(patch, reach, new Scale(58.0, 26.0, 73));
    for (var k = 0; k < BlockChunk.LAYER; k++) {
      var dx = k % 16;
      var dz = k / 16;
      var depth = depth(patch, dx, dz);
      if (depth == null) continue;
      for (var y = depth.low(); y <= depth.high(); y++) {
        if (tunnel(first.at(dx, y, dz), second.at(dx, y, dz)) || hollow.at(dx, y, dz) > .6) {
          patch.chunk.set(patch.x(dx), y, patch.z(dz), null);
        }
      }
    }
  }

  private static boolean tunnel(double u, double v) {
    return Math.abs(u) < TUNNEL && Math.abs(v) < TUNNEL && Math.hypot(u, v) < TUNNEL;
  }

  /** How deep a column may be cut, or null for not at all. Never under or beside a lake. */
  private Patch.@Nullable Reach depth(Patch patch, int dx, int dz) {
    var s = patch.at(dx, dz);
    if (s == null || s.top() - s.bottom() <= THICK || s.hold() > 0) return null;
    var bed = bed(patch, s, dx, dz);
    var mouth = bed == NONE && noise.at(patch.x(dx) / 70.0, patch.z(dz) / 70.0, 74) > .3;
    return new Patch.Reach(
        s.bottom() + SHELL, Math.min(bed - SHELL, s.top() - (mouth ? 0 : SHELL)));
  }

  /** Lowest lake bed within two blocks. */
  private static int bed(Patch patch, Span s, int dx, int dz) {
    var bed = s.wet() ? s.top() : NONE;
    for (var k = 0; k < 8; k++) {
      var far = 1 + k / 4;
      var o = patch.at(dx + Turn.dx(k % 4) * far, dz + Turn.dz(k % 4) * far);
      if (o != null && o.wet()) bed = Math.min(bed, o.top());
    }
    return bed;
  }
}
