package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.skyplay.domain.race.Course;
import com.shepherdjerred.thestorm.skyplay.domain.race.Point;
import com.shepherdjerred.thestorm.skyplay.domain.race.Ring;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;
import org.bukkit.Color;
import org.bukkit.Material;
import org.bukkit.entity.BlockDisplay;
import org.bukkit.entity.Display;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;
import org.bukkit.util.Transformation;
import org.joml.Matrix3f;
import org.joml.Quaternionf;
import org.joml.Vector3f;

/** The next two rings as one racer sees them: gold to fly through now, white after it. */
final class Hoops {

  private static final int PIECES = 16;
  private static final float THICK = 0.5f;

  /** How many rings are shown at once. */
  private static final int AHEAD = 2;

  /** Times the usual distance a display is drawn from. */
  private static final float RANGE = 4;

  private final Plugin plugin;
  private final Player racer;
  private final Course course;
  private final double radius;
  private final Map<Integer, List<BlockDisplay>> shown = new HashMap<>();

  Hoops(Plugin plugin, Player racer, Course course, double radius) {
    this.plugin = plugin;
    this.racer = racer;
    this.course = course;
    this.radius = radius;
  }

  /** Shows the ring {@code next} and the one after it, as far as the world is loaded there. */
  void show(int next) {
    shown
        .entrySet()
        .removeIf(entry -> {
          if (entry.getKey() >= next && entry.getValue().stream().allMatch(Entity::isValid)) {
            return false;
          }
          entry.getValue().forEach(Entity::remove);
          return true;
        });
    for (var ring = next; ring < Math.min(next + AHEAD, course.rings().size()); ring++) {
      var center = Places.location(racer.getWorld(), course.rings().get(ring));
      if (!shown.containsKey(ring) && center.isChunkLoaded()) {
        shown.put(ring, build(course.ring(ring, radius)));
      }
      paint(shown.getOrDefault(ring, List.of()), material(ring, next), ring == next);
    }
  }

  private Material material(int ring, int next) {
    if (ring == course.rings().size() - 1) {
      return Material.EMERALD_BLOCK;
    }
    return ring == next ? Material.GOLD_BLOCK : Material.QUARTZ_BLOCK;
  }

  private static void paint(List<BlockDisplay> hoop, Material material, boolean bright) {
    for (var piece : hoop) {
      if (piece.getBlock().getMaterial() != material) {
        piece.setBlock(material.createBlockData());
      }
      piece.setGlowing(bright);
    }
  }

  private List<BlockDisplay> build(Ring ring) {
    var at = Places.location(racer.getWorld(), ring.center());
    return IntStream.range(0, PIECES)
        .mapToObj(piece ->
            at.getWorld()
                .spawn(at, BlockDisplay.class, display -> dress(display, shape(ring, piece))))
        .toList();
  }

  private void dress(BlockDisplay display, Transformation shape) {
    display.setPersistent(false);
    display.setVisibleByDefault(false);
    racer.showEntity(plugin, display);
    display.setTransformation(shape);
    display.setBrightness(new Display.Brightness(15, 15));
    display.setGlowColorOverride(Color.YELLOW);
    display.setViewRange(RANGE);
  }

  /** One straight piece of the hoop, standing just outside the ring's edge. */
  private Transformation shape(Ring ring, int piece) {
    var facing = ring.facing();
    var side = new Point(-facing.z(), 0, facing.x()).unit();
    var up = cross(side, facing);
    var angle = 2 * Math.PI * piece / PIECES;
    var out = side.times(Math.cos(angle)).plus(up.times(Math.sin(angle)));
    var along = up.times(Math.cos(angle)).minus(side.times(Math.sin(angle)));
    var turn =
        new Matrix3f(joml(out), joml(along), joml(cross(out, along)))
            .getNormalizedRotation(new Quaternionf());
    var size =
        new Vector3f(THICK, (float) (2 * (radius + THICK) * Math.tan(Math.PI / PIECES)), THICK);
    var corner = turn.transform(new Vector3f(size).mul(-0.5f));
    return new Transformation(
        joml(out.times(radius + THICK / 2)).add(corner), turn, size, new Quaternionf());
  }

  private static Point cross(Point a, Point b) {
    return new Point(
        a.y() * b.z() - a.z() * b.y(),
        a.z() * b.x() - a.x() * b.z(),
        a.x() * b.y() - a.y() * b.x());
  }

  private static Vector3f joml(Point point) {
    return new Vector3f((float) point.x(), (float) point.y(), (float) point.z());
  }

  void clear() {
    shown.values().forEach(hoop -> hoop.forEach(Entity::remove));
    shown.clear();
  }
}
