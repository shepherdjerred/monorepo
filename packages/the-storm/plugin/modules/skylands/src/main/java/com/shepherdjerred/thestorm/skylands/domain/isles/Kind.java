package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Family.FROST;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Family.GROWTH;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Family.RUINS;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Family.STORM;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Family.TEMPERATE;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Kind.Mount.EDGE;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Kind.Mount.INSIDE;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Kind.Mount.LINK;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Kind.Mount.PLOT;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Kind.Mount.SPAN;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Kind.Mount.UNDER;

import java.util.Arrays;
import java.util.Locale;

/** Every kind of structure: where it may stand, the room it needs, and how many there should be. */
public enum Kind {
  // landmarks
  STORM_SPIRE(PLOT, size(22, 100, 8), count(6, 1, 52), STORM),
  INVERTED_KEEP(UNDER, size(28, 20, 103), count(5, 1, 118)),
  SUNKEN_LIBRARY(INSIDE, size(26, 16, 44), count(6, 1, 90), RUINS),
  ROOT_HOLLOW(INSIDE, size(24, 34, 40), count(6, 1, 105), GROWTH),
  SKY_LEVIATHAN(SPAN, size(20, 34, 30), count(4, 1, 0)),
  FROZEN_TITAN(PLOT, size(26, 84, 8), count(4, 1, 55), FROST),
  CLOCKWORK_OBSERVATORY(PLOT, size(21, 50, 8), count(5, 1, 90)),
  // places
  SKYPORT(EDGE, size(26, 52, 28), count(10, 0, 105)),
  VILLAGE(PLOT, size(50, 26, 8), count(24, 0, 120)),
  SKYSHIP_WRECK(PLOT, size(28, 44, 6), count(30, 0, 60)),
  CLOUD_MONASTERY(EDGE, size(25, 50, 26), count(8, 1, 90)),
  GIANT_BEANSTALK(LINK, size(13, 0, 4), count(10, 0, 0)),
  GREAT_BRIDGE(SPAN, size(12, 26, 40), count(17, 0, 0)),
  // small finds
  HERMIT_HUT(PLOT, size(10, 23, 4), count(30, 0, 18)),
  HANGING_COTTAGE(EDGE, size(7, 10, 20), count(20, 0, 24)),
  CRASHED_GLIDER(PLOT, size(7, 8, 3), count(30, 0, 14)),
  FISHING_PIER(EDGE, size(6, 9, 10), count(24, 0, 20)),
  WIND_SHRINE(PLOT, size(7, 14, 4), count(24, 0, 16)),
  FALLEN_STATUE(PLOT, size(9, 14, 4), count(24, 0, 20)),
  OLD_DIGGINGS(INSIDE, size(10, 10, 24), count(20, 0, 60)),
  LANTERN_CAIRN(PLOT, size(3, 9, 3), count(50, 0, 11)),
  WINDMILL_FARM(PLOT, size(14, 30, 5), count(14, 0, 52), TEMPERATE),
  GIANT_BEEHIVE(PLOT, size(9, 24, 4), count(12, 0, 24), TEMPERATE, GROWTH),
  OVERGROWN_GREENHOUSE(PLOT, size(11, 16, 4), count(12, 0, 30), GROWTH),
  STILT_HUT(PLOT, size(7, 15, 6), count(12, 0, 52), GROWTH),
  HOT_SPRING(INSIDE, size(9, 8, 7), count(12, 0, 24), FROST),
  FROZEN_CARAVAN(PLOT, size(10, 9, 3), count(12, 0, 22), FROST),
  BURIED_BAZAAR(INSIDE, size(13, 9, 16), count(12, 0, 52), RUINS),
  LIGHTNING_RIG(PLOT, size(7, 24, 4), count(16, 0, 16), STORM);

  /** How a structure meets the land. */
  enum Mount {
    PLOT,
    UNDER,
    EDGE,
    INSIDE,
    SPAN,
    LINK
  }

  /** The room kept free: {@code radius} blocks around, {@code up} above the origin and down. */
  record Size(int radius, int up, int down) {}

  /**
   * What the planner aims for.
   *
   * @param wanted how many in the world
   * @param ring how far out the first may stand, in rings around the hub
   * @param land least radius of an island that can hold one
   */
  record Count(int wanted, int ring, int land) {}

  private final Mount mount;
  private final int radius;
  private final int up;
  private final int down;
  private final int wanted;
  private final int ring;
  private final int land;

  /** Names of the families it may stand with. */
  private final String families;

  /** How many those are. */
  private final int choices;

  Kind(Mount mount, Size size, Count count, Family... families) {
    this.mount = mount;
    radius = size.radius();
    up = size.up();
    down = size.down();
    wanted = count.wanted();
    ring = count.ring();
    land = count.land();
    var allowed = families.length == 0 ? Family.values() : families;
    this.families = Arrays.toString(allowed);
    choices = allowed.length;
  }

  private static Size size(int radius, int up, int down) {
    return new Size(radius, up, down);
  }

  private static Count count(int wanted, int ring, int land) {
    return new Count(wanted, ring, land);
  }

  Mount mount() {
    return mount;
  }

  int radius() {
    return radius;
  }

  int up() {
    return up;
  }

  int down() {
    return down;
  }

  Count count() {
    return new Count(wanted, ring, land);
  }

  boolean grows(Family family) {
    return families.contains(family.name());
  }

  /** How many families it may stand with. */
  int choices() {
    return choices;
  }

  /** How far an edge piece reaches over the void. */
  int out() {
    return this == SKYPORT ? 60 : mount == EDGE ? radius + 6 : 0;
  }

  /** The seven large sights with a main reward. */
  public boolean landmark() {
    return compareTo(CLOCKWORK_OBSERVATORY) <= 0;
  }

  /** Small things to come across. */
  public boolean find() {
    return compareTo(HERMIT_HUT) >= 0;
  }

  /** The kind with a slug. */
  public static Kind of(String slug) {
    for (var kind : values()) if (kind.slug().equals(slug)) return kind;
    throw new IllegalArgumentException("Unknown kind of structure: " + slug);
  }

  /** {@code storm-spire}. */
  public String slug() {
    return name().toLowerCase(Locale.ROOT).replace('_', '-');
  }
}
