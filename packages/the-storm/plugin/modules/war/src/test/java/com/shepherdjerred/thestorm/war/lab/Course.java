package com.shepherdjerred.thestorm.war.lab;

import java.util.List;

/**
 * What a battle in the lab is.
 *
 * @param name what it is asked for by
 * @param size how many automatons each side has
 * @param defended whether the defenders turn up
 * @param shelling how the ground is broken up while they fight
 */
record Course(String name, int size, boolean defended, Shelling shelling) {

  /** Which posts blasts fall on. */
  enum Aim {
    /** Those attackers are being sent to, where defenders stand: one side is shelled. */
    FRONT,
    /** Those where either side stands, one side and then the other. */
    BOTH
  }

  /**
   * Blasts on posts, which hurt whoever is near.
   *
   * @param everySeconds how long between them; no blasts at all when 0
   * @param radius how far each reaches, in blocks
   * @param aim which posts they fall on
   */
  record Shelling(double everySeconds, double radius, Aim aim) {
    /** Roughly how wide a hole each step of power digs in earth, as a radius in blocks. */
    static final double HOLE_PER_POWER = 0.65;

    static final Shelling NONE = new Shelling(0, 0, Aim.FRONT);

    /** How strong a blast digs holes this wide, on the scale where TNT is 4. */
    double power() {
      return radius / HOLE_PER_POWER;
    }

    /** Whether one falls at the end of {@code seconds}, which move on by {@code step}. */
    boolean due(double seconds, double step) {
      return everySeconds > 0 && seconds % everySeconds < step;
    }
  }

  private static final List<Course> ALL =
      List.of(
          new Course("drill", 50, false, Shelling.NONE),
          new Course("craters", 50, false, new Shelling(4, 3, Aim.FRONT)),
          new Course("battle", 50, true, Shelling.NONE),
          new Course("shelled", 50, true, new Shelling(4, 3, Aim.BOTH)),
          new Course("player", 50, true, Shelling.NONE));

  static Course named(String name) {
    return ALL.stream()
        .filter(course -> course.name.equals(name))
        .findFirst()
        .orElseThrow(() ->
            new IllegalArgumentException(
                "no course " + name + "; there are " + ALL.stream().map(Course::name).toList()));
  }

  /** Whether a player fights among the attackers. */
  boolean played() {
    return name.equals("player");
  }

  Course shelled(Shelling shells) {
    return new Course(name, size, defended, shells);
  }

  Course sized(int automatons) {
    return new Course(name, automatons, defended, shelling);
  }
}
