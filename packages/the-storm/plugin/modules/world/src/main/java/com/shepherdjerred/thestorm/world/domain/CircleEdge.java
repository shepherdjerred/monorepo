package com.shepherdjerred.thestorm.world.domain;

/**
 * The edge of a circular world border, in block columns.
 *
 * @param world the world name
 * @param centerX disc center x
 * @param centerZ disc center z
 * @param radius disc radius in blocks
 */
public record CircleEdge(String world, double centerX, double centerZ, double radius) {

  /** How far past the disc a wall's far sides sit, so they never show near the near edge. */
  private static final double FAR_SIDE_SPARE = 16;

  public CircleEdge {
    if (!Double.isFinite(radius) || radius <= 0) {
      throw new IllegalArgumentException("circle radius must be positive: " + radius);
    }
  }

  /** Whether the column at ({@code x}, {@code z}) is inside the disc. */
  public boolean contains(double x, double z) {
    var dx = x - centerX;
    var dz = z - centerZ;
    return dx * dx + dz * dz <= radius * radius;
  }

  /** Blocks from ({@code x}, {@code z}) to the edge; negative outside the disc. */
  public double distanceToEdge(double x, double z) {
    return radius - Math.hypot(x - centerX, z - centerZ);
  }

  /**
   * Whether a move may happen: it ends inside the disc, or it ends no farther from the center than
   * it began. Someone already outside can walk back in but never farther out.
   */
  public boolean allows(double fromX, double fromZ, double toX, double toZ) {
    if (contains(toX, toZ)) {
      return true;
    }
    var from = Math.hypot(fromX - centerX, fromZ - centerZ);
    var to = Math.hypot(toX - centerX, toZ - centerZ);
    return to <= from;
  }

  /**
   * The column {@code margin} blocks inside the edge on the line from the center through ({@code
   * x}, {@code z}); the center itself when that point is the center.
   */
  public Column inward(double x, double z, double margin) {
    if (margin < 0 || margin >= radius) {
      throw new IllegalArgumentException("margin must be inside the radius: " + margin);
    }
    var dx = x - centerX;
    var dz = z - centerZ;
    var distance = Math.hypot(dx, dz);
    if (distance == 0) {
      return new Column(centerX, centerZ);
    }
    var scale = (radius - margin) / distance;
    return new Column(centerX + dx * scale, centerZ + dz * scale);
  }

  /**
   * The vanilla square border to show a player at ({@code x}, {@code z}), with one corner on this
   * circle in the player's quadrant. Every column of that quadrant behind the corner lies inside
   * the disc, so the two walls meeting at the corner stop the player at or before the edge, and a
   * corner shown earlier stays safe until it is replaced.
   *
   * <p>The corner leaves the player's body ({@code clearance} blocks either side of their column)
   * equal room before each wall. Near the edge, the wall facing them then sits on the circle and
   * the other runs along it. A player already touching the edge gets the corner straight out from
   * the center.
   */
  public Wall wall(double x, double z, double clearance) {
    if (clearance < 0 || clearance >= radius) {
      throw new IllegalArgumentException("clearance must be inside the radius: " + clearance);
    }
    var dx = x - centerX;
    var dz = z - centerZ;
    var signX = dx < 0 ? -1 : 1;
    var signZ = dz < 0 ? -1 : 1;
    var reachX = Math.abs(dx) + clearance;
    var reachZ = Math.abs(dz) + clearance;
    double cornerX;
    double cornerZ;
    if (reachX * reachX + reachZ * reachZ >= radius * radius) {
      var scale = radius / Math.max(Math.hypot(dx, dz), Double.MIN_NORMAL);
      cornerX = Math.abs(dx) * scale;
      cornerZ = Math.abs(dz) * scale;
    } else {
      // (reachX + room)^2 + (reachZ + room)^2 = radius^2, for the non-negative room.
      var gap = reachX - reachZ;
      var room = (Math.sqrt(2 * radius * radius - gap * gap) - reachX - reachZ) / 2;
      cornerX = reachX + room;
      cornerZ = reachZ + room;
    }
    var size = 2 * (radius + FAR_SIDE_SPARE);
    return new Wall(
        centerX + signX * (cornerX - size / 2), centerZ + signZ * (cornerZ - size / 2), size);
  }

  /**
   * A horizontal position.
   *
   * @param x block x
   * @param z block z
   */
  public record Column(double x, double z) {}

  /**
   * A square vanilla border shown to one player.
   *
   * @param centerX border center x
   * @param centerZ border center z
   * @param size the side length
   */
  public record Wall(double centerX, double centerZ, double size) {

    /** Whether the square contains the column at ({@code x}, {@code z}). */
    public boolean contains(double x, double z) {
      var half = size / 2;
      return Math.abs(x - centerX) <= half && Math.abs(z - centerZ) <= half;
    }
  }
}
