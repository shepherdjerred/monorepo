package com.shepherdjerred.thestorm.skylands.domain.isles;

/**
 * Where an authored piece stands and which way it faces.
 *
 * @param seed deals its variant
 */
record Frame(Spot at, int turn, long seed) {
  static Frame of(Site s) {
    return new Frame(s.line().from(), s.turn(), s.seed());
  }

  /** The quarter turn whose front points most nearly along a direction. */
  static int toward(double dx, double dz) {
    var best = 0;
    for (var k = 1; k < 4; k++) {
      if (Turn.dx(k) * dx + Turn.dz(k) * dz > Turn.dx(best) * dx + Turn.dz(best) * dz) best = k;
    }
    return best;
  }

  /** A gatehouse of a bridge, facing the gap. The two on one bridge are never the same. */
  static Frame gate(Site s, boolean far) {
    var side = far ? -1 : 1;
    var turn = toward(side * (s.ex() - s.x()), side * (s.ez() - s.z()));
    return new Frame(far ? s.line().to() : s.line().from(), turn, far ? s.seed() + 128 : s.seed());
  }

  int x() {
    return at.x();
  }

  int y() {
    return at.y();
  }

  int z() {
    return at.z();
  }

  /** A number from 1 to a count. */
  int variant(int count) {
    return 1 + (int) Long.remainderUnsigned(seed >>> 7, count);
  }

  /** The place at an offset in the piece's own frame. */
  Spot place(int dx, int dy, int dz) {
    return new Spot(x() + Turn.x(dx, dz, turn), y() + dy, z() + Turn.z(dx, dz, turn));
  }

  /** The place some way in front, or behind. */
  Spot ahead(int far) {
    return new Spot(x() + Turn.dx(turn) * far, y(), z() + Turn.dz(turn) * far);
  }
}
