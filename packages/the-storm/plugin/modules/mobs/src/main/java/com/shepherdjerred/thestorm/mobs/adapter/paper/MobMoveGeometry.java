package com.shepherdjerred.thestorm.mobs.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.mobs.adapter.paper.MobMoveProfiles.Special;
import org.bukkit.FluidCollisionMode;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.util.Vector;

/** The path or area committed to when a mob starts its warning. */
final class MobMoveGeometry {
  static final double RADIUS = 3;
  private static final double FAN_ANGLE = 0.20;
  private static final double ARC_ANGLE = Math.PI / 3;

  enum Shape {
    RING,
    SELF_RING,
    ARC,
    LINE,
    AIM,
    GROUND_AIM,
    FAN,
    DESTINATION
  }

  record Mark(Location origin, Location end, Shape shape) {
    Vector forward() {
      return MobReactions.heading(origin, end);
    }

    Location center() {
      return shape == Shape.ARC ? origin : end;
    }

    boolean covers(Player player) {
      var feet = requireNonNull(player.getLocation());
      if (!origin.getWorld().equals(feet.getWorld())) return false;
      return switch (shape) {
        case ARC ->
            origin.distanceSquared(feet) <= RADIUS * RADIUS
                && forward().dot(MobReactions.heading(origin, feet)) >= 0.5
                && clear(origin.clone().add(0, 0.75, 0), player.getEyeLocation());
        case LINE -> inLane(feet) && clear(origin.clone().add(0, 0.75, 0), player.getEyeLocation());
        case RING, SELF_RING ->
            end.distanceSquared(feet) <= RADIUS * RADIUS
                && clear(end.clone().add(0, 0.50, 0), player.getEyeLocation());
        case AIM, GROUND_AIM, FAN, DESTINATION -> false;
      };
    }

    private boolean inLane(Location at) {
      var delta = at.toVector().subtract(origin.toVector());
      var along = delta.dot(forward());
      return along >= 0
          && along <= origin.distance(end)
          && Math.abs(delta.getY()) < 2
          && delta.clone().setY(0).subtract(forward().multiply(along)).lengthSquared() <= 1;
    }
  }

  private MobMoveGeometry() {}

  static Mark snapshot(Special special, Mob mob, Player target) {
    var origin = mob.getLocation();
    var feet = requireNonNull(target.getLocation());
    var forward = MobReactions.heading(origin, feet);
    var shape = special.shape();
    return switch (shape) {
      case ARC -> new Mark(origin, origin.clone().add(forward), shape);
      case LINE ->
          new Mark(origin, origin.clone().add(forward.multiply(laneLength(origin, feet))), shape);
      case AIM, FAN -> new Mark(mob.getEyeLocation(), target.getEyeLocation(), shape);
      case GROUND_AIM -> new Mark(mob.getEyeLocation(), feet, shape);
      case DESTINATION ->
          new Mark(
              origin,
              feet.clone()
                  .subtract(
                      new Vector(
                              -Math.sin(Math.toRadians(feet.getYaw())),
                              0,
                              Math.cos(Math.toRadians(feet.getYaw())))
                          .multiply(1.5)),
              shape);
      case SELF_RING -> new Mark(origin, origin, shape);
      case RING -> new Mark(origin, feet, shape);
    };
  }

  static void warn(Mark mark) {
    var world = mark.origin().getWorld();
    world.playSound(mark.origin(), Sound.BLOCK_NOTE_BLOCK_HAT, 0.75f, 0.8f);
    switch (mark.shape()) {
      case RING, SELF_RING -> arc(mark.end(), new Vector(1, 0, 0), Math.PI, 24);
      case ARC -> arc(mark.origin(), mark.forward(), ARC_ANGLE, 12);
      case LINE, AIM, GROUND_AIM ->
          drawLine(mark.origin(), mark.end().toVector().subtract(mark.origin().toVector()));
      case FAN -> {
        var delta = mark.end().toVector().subtract(mark.origin().toVector());
        drawLine(mark.origin(), delta.clone().rotateAroundY(-FAN_ANGLE));
        drawLine(mark.origin(), delta);
        drawLine(mark.origin(), delta.clone().rotateAroundY(FAN_ANGLE));
      }
      case DESTINATION -> world.spawnParticle(Particle.PORTAL, mark.end(), 20, 0.3, 0.5, 0.3, 0);
    }
  }

  private static double laneLength(Location origin, Location feet) {
    return Math.clamp(origin.distance(feet) + 1, 3, 8);
  }

  private static void arc(Location center, Vector forward, double angle, int points) {
    for (int i = 0; i <= points; i++) {
      var edge = forward.clone().rotateAroundY((2.0 * i / points - 1) * angle);
      spark(center.clone().add(edge.multiply(RADIUS)).add(0, 0.2, 0));
    }
  }

  private static void drawLine(Location origin, Vector line) {
    var length = line.length();
    if (length < 0.01) return;
    var step = line.clone().normalize().multiply(0.5);
    var end = Math.min(40, (int) (length * 2));
    for (var i = 1; i <= end; i++) spark(origin.clone().add(step.clone().multiply(i)));
  }

  private static void spark(Location at) {
    at.getWorld().spawnParticle(Particle.ELECTRIC_SPARK, at, 1, 0, 0, 0, 0);
  }

  static void traceImpact(Mark mark, Particle particle) {
    var height = mark.origin().clone().add(0, 0.75, 0);
    var motion = mark.end().toVector().subtract(height.toVector());
    var world = height.getWorld();
    for (var segment = 1; segment <= 5; segment++) {
      var spot = height.clone().add(motion.clone().multiply(segment / 5.0));
      world.spawnParticle(particle, spot, 1, 0, 0, 0, 0);
    }
    world.spawnParticle(particle, mark.end(), 6, 0.45, 0.25, 0.45, 0.01);
  }

  static boolean clear(Location from, Location to) {
    var delta = to.toVector().subtract(from.toVector());
    return delta.lengthSquared() < 0.001
        || from.getWorld()
                .rayTraceBlocks(from, delta, delta.length(), FluidCollisionMode.NEVER, true)
            == null;
  }
}
