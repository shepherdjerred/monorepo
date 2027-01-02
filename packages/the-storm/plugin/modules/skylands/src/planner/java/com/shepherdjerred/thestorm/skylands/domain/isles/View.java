package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.awt.image.BufferedImage;
import java.util.stream.IntStream;

/** A picture of the world from a distance. */
final class View {
  private static final int WIDTH = 1600;
  private static final int HEIGHT = 900;
  private static final double LENS = Math.tan(Math.toRadians(37));
  private static final Vec SUN = new Vec(.45, .75, -.48);

  private final Volume volume;
  private final Vec eye;
  private final double yaw;
  private final double pitch;

  /**
   * Looks at a point.
   *
   * @param at the point in the middle of the picture
   * @param yaw in radians; 0 looks toward +z
   * @param back how far away the camera is
   * @param pitch in degrees; negative looks down
   */
  record Shot(Vec at, double yaw, double back, double pitch) {
    private Vec eye() {
      var tilt = Math.toRadians(pitch);
      var flat = back * Math.cos(tilt);
      return new Vec(
          at.x() - Math.sin(yaw) * flat,
          Math.clamp(at.y() - Math.sin(tilt) * back, -60, 400),
          at.z() - Math.cos(yaw) * flat);
    }
  }

  private View(Isles isles, Colors colors, Shot shot) {
    eye = shot.eye();
    yaw = shot.yaw();
    pitch = Math.toRadians(shot.pitch());
    var ahead = Volume.SIDE * .42;
    var half = Volume.SIDE / 2;
    var low =
        new Spot(
            (int) (eye.x() + Math.sin(yaw) * ahead) - half,
            0,
            (int) (eye.z() + Math.cos(yaw) * ahead) - half);
    volume = new Volume(isles, colors, low);
  }

  static BufferedImage draw(Isles isles, Colors colors, Shot shot) {
    var view = new View(isles, colors, shot);
    var image = new BufferedImage(WIDTH, HEIGHT, BufferedImage.TYPE_INT_RGB);
    IntStream.range(0, HEIGHT)
        .parallel()
        .forEach(j -> {
          for (var i = 0; i < WIDTH; i++) {
            // Two samples for each pixel soften the edges.
            image.setRGB(i, j, Colors.mix(view.color(i, j), view.color(i + .5, j + .5), .5));
          }
        });
    return image;
  }

  /** The way a ray through one point of the picture goes. */
  private Vec way(double i, double j) {
    var u = (i - WIDTH / 2.0) / (WIDTH / 2.0) * LENS;
    var q = -(j - HEIGHT / 2.0) / (WIDTH / 2.0) * LENS;
    var flat = Math.cos(pitch) - q * Math.sin(pitch);
    var x = u * Math.cos(yaw) + flat * Math.sin(yaw);
    var y = Math.sin(pitch) + q * Math.cos(pitch);
    var z = -u * Math.sin(yaw) + flat * Math.cos(yaw);
    var n = Math.sqrt(x * x + y * y + z * z);
    return new Vec(x / n, y / n, z / n);
  }

  private int color(double i, double j) {
    var way = way(i, j);
    var sky = Colors.mix(0xc9dcf2, 0x5b8fd6, Math.clamp(way.y() * 1.6 + .45, 0, 1));
    var hit = volume.cast(eye, way, 1500);
    if (hit == null) return sky;
    var lit = Colors.shade(hit.color(), light(hit, way) * 1.12);
    return Colors.mix(lit, sky, Math.clamp((hit.far() - 220) / 1200, 0, .8));
  }

  private double light(Volume.Hit hit, Vec way) {
    var up = hit.side() == 1;
    if (up && hit.out() < 0) return .42 * .62;
    var face =
        switch (hit.side()) {
          case 0 -> .74;
          case 1 -> 1;
          default -> .62;
        };
    var off = hit.out() * .02;
    var at =
        new Vec(
            eye.x() + way.x() * hit.far() + (hit.side() == 0 ? off : 0),
            eye.y() + way.y() * hit.far() + (up ? off : 0),
            eye.z() + way.z() * hit.far() + (hit.side() == 2 ? off : 0));
    return volume.cast(at, SUN, 160) == null ? face : face * .62;
  }
}
