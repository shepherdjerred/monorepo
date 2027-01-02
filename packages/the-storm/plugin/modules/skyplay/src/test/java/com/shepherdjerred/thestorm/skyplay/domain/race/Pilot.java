package com.shepherdjerred.thestorm.skyplay.domain.race;

import com.shepherdjerred.thestorm.skyplay.domain.race.Flight.Fix;
import com.shepherdjerred.thestorm.skyplay.domain.race.Flight.Step;
import com.shepherdjerred.thestorm.skyplay.domain.race.RacesConfig.Rules;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/**
 * Flies a course the way the client flies an elytra, steering at the next ring with the steady
 * slope that brings them to it, or to a fixed miss above or below its middle.
 */
final class Pilot {

  private static final double GRAVITY = 0.08;

  /** This close to a ring a pilot already looks at the one after it, which is where it throws. */
  private static final double NEAR = 12;

  private final Course course;
  private final Rules rules;
  private final double miss;
  private final List<Point> track = new ArrayList<>();
  private Point velocity;

  Pilot(Course course, Rules rules, double miss) {
    this.course = course;
    this.rules = rules;
    this.miss = miss;
    this.velocity = course.heading().times(rules.push());
  }

  /** Everywhere the last flight went. */
  List<Point> track() {
    return List.copyOf(track);
  }

  /** The flight's end, finished or not. */
  Flight fly() {
    var flight = new Flight(course, rules.radius());
    var at = course.start().launch();
    var time = Instant.EPOCH;
    var tick = Duration.ofMillis(50);
    for (var ticks = 0; ticks < rules.limit().toSeconds() * 20; ticks++) {
      var target = course.rings().get(flight.passed());
      var look =
          target.distance(at) < NEAR && flight.passed() + 1 < course.rings().size()
              ? course.rings().get(flight.passed() + 1).minus(at).unit()
              : aim(at, target.plus(new Point(0, miss, 0)));
      velocity = glide(velocity, look);
      var next = at.plus(velocity);
      track.add(next);
      var step = flight.move(new Fix(at, time), new Fix(next, time.plus(tick)));
      if (step == Step.FINISHED || step == Step.MISSED) {
        return flight;
      }
      if (step == Step.RING) {
        velocity = look.times(rules.push());
      }
      at = next;
      time = time.plus(tick);
    }
    return flight;
  }

  /** The look, held steady, that passes {@code target} closest. */
  private Point aim(Point at, Point target) {
    var way = new Point(target.x() - at.x(), 0, target.z() - at.z()).unit();
    var best = way;
    var closest = Double.MAX_VALUE;
    for (var degrees = -70; degrees <= 45; degrees++) {
      var slope = Math.toRadians(degrees);
      var look = way.times(Math.cos(slope)).plus(new Point(0, Math.sin(slope), 0));
      var off = missed(at, target, look);
      if (off < closest) {
        closest = off;
        best = look;
      }
    }
    return best;
  }

  private double missed(Point at, Point target, Point look) {
    var place = at;
    var speed = velocity;
    var closest = at.distance(target);
    for (var ticks = 0; ticks < 120; ticks++) {
      speed = glide(speed, look);
      place = place.plus(speed);
      var left = place.distance(target);
      if (left > closest + 1) {
        break;
      }
      closest = Math.min(closest, left);
    }
    return closest;
  }

  /** One tick of vanilla's elytra flight. */
  private static Point glide(Point velocity, Point look) {
    var flat = Math.hypot(look.x(), look.z());
    var speed = Math.hypot(velocity.x(), velocity.z());
    var level = flat * flat;
    var x = velocity.x();
    var y = velocity.y() + GRAVITY * (-1 + level * 0.75);
    var z = velocity.z();
    if (y < 0) {
      var carried = y * -0.1 * level;
      x += look.x() * carried / flat;
      y += carried;
      z += look.z() * carried / flat;
    }
    if (look.y() > 0) {
      var climbed = speed * look.y() * 0.04;
      x -= look.x() * climbed / flat;
      y += climbed * 3.2;
      z -= look.z() * climbed / flat;
    }
    x += (look.x() / flat * speed - x) * 0.1;
    z += (look.z() / flat * speed - z) * 0.1;
    return new Point(x * 0.99, y * 0.98, z * 0.99);
  }
}
