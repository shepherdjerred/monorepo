package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.skyplay.domain.race.Point;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.entity.Entity;
import org.bukkit.util.Vector;

/** Between the races' points and the server's locations. */
final class Places {

  private Places() {}

  static Point point(Location at) {
    return new Point(at.getX(), at.getY(), at.getZ());
  }

  static Vector vector(Point point) {
    return new Vector(point.x(), point.y(), point.z());
  }

  static Location location(World world, Point at) {
    return new Location(world, at.x(), at.y(), at.z());
  }

  /** {@code at}, looking along {@code heading}. */
  static Location location(World world, Point at, Point heading) {
    return location(world, at).setDirection(vector(heading));
  }

  /** Takes an entity: a player's own location is {@code OfflinePlayer}'s nullable one. */
  static Location of(Entity entity) {
    return entity.getLocation();
  }
}
