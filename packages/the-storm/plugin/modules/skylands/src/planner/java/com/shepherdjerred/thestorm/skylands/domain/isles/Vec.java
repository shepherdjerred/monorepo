package com.shepherdjerred.thestorm.skylands.domain.isles;

/** A point or direction in the world. */
record Vec(double x, double y, double z) {
  Vec plus(Vec o) {
    return new Vec(x + o.x, y + o.y, z + o.z);
  }

  Vec less(Vec o) {
    return new Vec(x - o.x, y - o.y, z - o.z);
  }

  Vec times(double k) {
    return new Vec(x * k, y * k, z * k);
  }

  double dot(Vec o) {
    return x * o.x + y * o.y + z * o.z;
  }

  Vec unit() {
    return times(1 / Math.sqrt(dot(this)));
  }

  /** The level direction to the right of this one. */
  Vec side() {
    var n = Math.hypot(x, z);
    return new Vec(-z / n, 0, x / n);
  }
}
