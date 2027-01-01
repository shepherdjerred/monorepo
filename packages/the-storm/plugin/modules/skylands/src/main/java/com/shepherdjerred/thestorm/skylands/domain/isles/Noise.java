package com.shepherdjerred.thestorm.skylands.domain.isles;

/** Seeded gradient noise, about -1..1. */
public final class Noise {
  private static final long SEED = 0x9E3779B97F4A7C15L;
  private static final long X = 0xC2B2AE3D27D4EB4FL;
  private static final long Y = 0x85EBCA77C2B2AE63L;
  private static final long Z = 0x165667B19E3779F9L;
  private static final long SALT = 0x27D4EB2F165667C5L;
  private static final long MIX = 0xD6E8FEB86659FD93L;

  /** Directions of the flat noise. Strict maths, so that every processor gets the same table. */
  private static final int DIRECTIONS = 1 << 16;

  private static final double[] COS = new double[DIRECTIONS];
  private static final double[] SIN = new double[DIRECTIONS];

  static {
    for (var k = 0; k < DIRECTIONS; k++) {
      var angle = k / 65536.0 * Math.PI * 2;
      COS[k] = StrictMath.cos(angle);
      SIN[k] = StrictMath.sin(angle);
    }
  }

  private final long base;

  public Noise(long seed) {
    base = seed * SEED;
  }

  double at(double x, double z, int salt) {
    var coarse = flat(x, z, salt);
    return Math.clamp((coarse + .5 * flat(x * 2.03 + 9, z * 2.03 - 4, salt + 50)) * 1.25, -1, 1);
  }

  double at(double x, double y, double z, int salt) {
    return Math.clamp(deep(x, y, z, salt) * 1.5, -1, 1);
  }

  static int fl(double v) {
    return (int) Math.floor(v);
  }

  static double lerp(double a, double b, double t) {
    return a + (b - a) * t;
  }

  static double smooth(double value) {
    var t = Math.clamp(value, 0, 1);
    return t * t * (3 - 2 * t);
  }

  static long mix(long value) {
    var h = (value ^ value >>> 32) * MIX;
    h = (h ^ h >>> 32) * MIX;
    return h ^ h >>> 32;
  }

  long hash(long x, long y, long z, int salt) {
    return mix(base + x * X + z * Z + y * Y + salt * SALT);
  }

  /** 0..1, one value per block. */
  double unit(int x, int y, int z, int salt) {
    return (hash(x, y, z, salt) >>> 11) * 0x1p-53;
  }

  private double flat(double x, double z, int salt) {
    var ix = fl(x);
    var iz = fl(z);
    var fx = x - ix;
    var fz = z - iz;
    var u = smooth(fx);
    var h = base + ix * X + iz * Z + salt * SALT;
    return lerp(
        lerp(slope(h, fx, fz), slope(h + X, fx - 1, fz), u),
        lerp(slope(h + Z, fx, fz - 1), slope(h + X + Z, fx - 1, fz - 1), u),
        smooth(fz));
  }

  private static double slope(long corner, double fx, double fz) {
    var h = (corner ^ corner >>> 32) * MIX;
    h ^= h >>> 32;
    var direction = (int) (h & 0xffff);
    return (COS[direction] * fx + SIN[direction] * fz) * 1.5;
  }

  private double deep(double x, double y, double z, int salt) {
    var ix = fl(x);
    var iy = fl(y);
    var iz = fl(z);
    var fx = x - ix;
    var fy = y - iy;
    var fz = z - iz;
    var h = base + ix * X + iz * Z + iy * Y + salt * SALT;
    return lerp(plane(h, fx, fy, fz), plane(h + Z, fx, fy, fz - 1), smooth(fz));
  }

  /** The four corners of a cell that share one z. */
  private static double plane(long h, double fx, double fy, double fz) {
    var u = smooth(fx);
    return lerp(
        lerp(pull(h, fx, fy, fz), pull(h + X, fx - 1, fy, fz), u),
        lerp(pull(h + Y, fx, fy - 1, fz), pull(h + X + Y, fx - 1, fy - 1, fz), u),
        smooth(fy));
  }

  /** Each corner pulls along two of the three axes. */
  private static double pull(long corner, double fx, double fy, double fz) {
    var h = mix(corner);
    var a = (h & 1) == 0 ? fx : -fx;
    var b = (h & 2) == 0 ? fy : -fy;
    var c = (h & 4) == 0 ? fz : -fz;
    return switch ((int) (h >> 3 & 3)) {
      case 0 -> b + c;
      case 1 -> a + c;
      default -> a + b;
    };
  }
}
