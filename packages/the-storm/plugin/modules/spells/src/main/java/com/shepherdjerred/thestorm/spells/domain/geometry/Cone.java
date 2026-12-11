package com.shepherdjerred.thestorm.spells.domain.geometry;

/**
 * A cone in front of the caster (Avalanche, Wyrmfire): what lies within a half-angle of the way
 * they face, and how far along that way.
 *
 * @param apex where the cone starts
 * @param axis the way it opens; any length, normalised here
 * @param range how far it reaches along the axis, in blocks
 * @param halfAngleDegrees how wide it opens on each side of the axis
 */
public record Cone(Vec3 apex, Vec3 axis, double range, double halfAngleDegrees) {

  public Cone {
    axis = axis.normalized();
    if (axis.equals(Vec3.ZERO)) {
      throw new IllegalArgumentException("a cone needs a direction");
    }
    if (!(range > 0) || !(halfAngleDegrees > 0 && halfAngleDegrees < 90)) {
      throw new IllegalArgumentException("a cone needs a range and a half-angle under 90 degrees");
    }
  }

  /** How far along the axis {@code point} lies; negative when it is behind the apex. */
  public double along(Vec3 point) {
    var offset = point.minus(apex);
    return offset.x() * axis.x() + offset.y() * axis.y() + offset.z() * axis.z();
  }

  /** True when {@code point} lies inside the cone. */
  public boolean contains(Vec3 point) {
    return slice(point, 0, range);
  }

  /**
   * True when {@code point} lies inside the cone between {@code from} and {@code to} blocks along
   * its axis: one step of a wave rolling out through the cone. The apex itself counts as inside.
   */
  public boolean slice(Vec3 point, double from, double to) {
    var along = along(point);
    if (along < from || along > to || along > range) {
      return false;
    }
    var offset = point.minus(apex);
    var distance = offset.length();
    if (distance < 1.0e-9) {
      return true;
    }
    var cosine = along / distance;
    return cosine >= Math.cos(Math.toRadians(halfAngleDegrees));
  }

  /** The point {@code distance} blocks along the axis. */
  public Vec3 at(double distance) {
    return apex.plus(axis.times(distance));
  }

  /** How wide the cone is {@code distance} blocks along its axis, edge to edge. */
  public double widthAt(double distance) {
    return 2 * Math.max(0, distance) * Math.tan(Math.toRadians(halfAngleDegrees));
  }
}
