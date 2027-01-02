package com.shepherdjerred.thestorm.skylands.domain.isles;

/**
 * Whether village paths can be walked without a jump.
 *
 * @param villages the villages whose paths are laid
 */
record Footpaths(Ground ground, Villages villages) {
  /** How many steps higher than one block the paths of a village have. */
  int steep(Site s) {
    var wide = Villages.RESERVE;
    var n = 0;
    for (var dx = -wide; dx <= wide; dx++) {
      for (var dz = -wide; dz <= wide; dz++) {
        if (Math.hypot(dx, dz) <= wide && steep(s.host(), s.x() + dx, s.z() + dz)) n++;
      }
    }
    return n;
  }

  private boolean steep(Island i, int x, int z) {
    if (!villages.path(x, z)) return false;
    var at = new Spot(x, 0, z);
    return steep(i, at, new Spot(x + 1, 0, z)) || steep(i, at, new Spot(x, 0, z + 1));
  }

  private boolean steep(Island i, Spot a, Spot b) {
    var s = ground.span(i, a.x(), a.z());
    var o = ground.span(i, b.x(), b.z());
    if (s == null || o == null || s.wet() || o.wet() || !villages.path(b.x(), b.z())) return false;
    var rise = villages.tread(ground, o, b.x(), b.z()) - villages.tread(ground, s, a.x(), a.z());
    return Math.abs(rise) > 1;
  }
}
