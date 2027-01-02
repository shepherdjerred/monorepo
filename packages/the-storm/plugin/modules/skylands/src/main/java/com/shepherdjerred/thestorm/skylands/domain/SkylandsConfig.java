package com.shepherdjerred.thestorm.skylands.domain;

import java.util.regex.Pattern;

/**
 * Boot identity of the world. The same JSON document is checked by the image's pre-start guard
 * before Paper can open an existing save. Terrain policy belongs to the generator.
 *
 * @param format names the generator, which is the only one there is
 * @param reset counts the worlds made with this format; raising it replaces the world
 */
public record SkylandsConfig(String world, long seed, String format, int reset) {

  /** The overworld build limits of a NORMAL world: y -64 up to, not including, 320. */
  public static final int MIN_Y = -64;

  public static final int MAX_Y = 320;
  private static final String FORMAT = "isles-v1";
  private static final Pattern WORLD = Pattern.compile("[a-z0-9_]+");

  public SkylandsConfig {
    if (!WORLD.matcher(world).matches()) {
      throw new IllegalArgumentException("world must be a lowercase key path: " + world);
    }
    if (!format.equals(FORMAT)) {
      throw new IllegalArgumentException("unknown Skylands format: " + format);
    }
    if (reset < 1) {
      throw new IllegalArgumentException("Skylands resets count from 1 but reset was " + reset);
    }
  }

  /** Names this making of the world, as the folders of retired worlds are named. */
  public String generation() {
    return format + "-" + reset;
  }
}
