package com.shepherdjerred.thestorm.spells.domain.flight;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Pattern;

/**
 * What puts a player back as they were before a spell made them fly: their game mode and flight
 * flags, where to return them (a projected spirit goes back to its body), how long to glide down
 * afterwards and whether they were hidden from other players.
 *
 * <p>{@link #encode} and {@link #decode} write it as the text marker stored on the player while
 * they fly, so a crash mid-flight restores them on their next join.
 *
 * @param gameMode the game mode's name, for example {@code SURVIVAL}
 * @param allowFlight whether they could fly before
 * @param flying whether they were flying before
 * @param returnTo where to put them back, if anywhere
 * @param glideSeconds how long a slow fall lasts after the flight; 0 for none
 * @param hidden whether other players stop seeing them while it lasts
 */
public record Grounding(
    String gameMode,
    boolean allowFlight,
    boolean flying,
    Optional<Place> returnTo,
    int glideSeconds,
    boolean hidden) {

  private static final String VERSION = "1";
  private static final String FIELDS = "\\|";
  private static final Pattern NAME = Pattern.compile("[A-Z_]+");
  private static final int PARTS = 7;
  private static final int PLACE_PARTS = 6;

  public Grounding {
    if (!NAME.matcher(gameMode).matches()) {
      throw new IllegalArgumentException("not a game mode name: " + gameMode);
    }
    if (glideSeconds < 0) {
      throw new IllegalArgumentException("glide must not be negative: " + glideSeconds);
    }
  }

  /**
   * A spot in a world.
   *
   * @param world the world's key, for example {@code minecraft:overworld}
   * @param position where
   * @param yaw facing
   * @param pitch looking up or down
   */
  public record Place(String world, Vec3 position, float yaw, float pitch) {
    public Place {
      if (world.isBlank() || world.contains("|") || world.contains(",")) {
        throw new IllegalArgumentException("not a world key: " + world);
      }
    }

    /** True when {@code point} in {@code pointWorld} lies within {@code radius} of this place. */
    public boolean within(String pointWorld, Vec3 point, double radius) {
      return world.equals(pointWorld) && position.distance(point) <= radius;
    }
  }

  /** The marker text: {@code 1|MODE|allow|flying|place-or-dash|glide|hidden}. */
  public String encode() {
    return String.join(
        "|",
        VERSION,
        gameMode,
        bit(allowFlight),
        bit(flying),
        returnTo.map(Grounding::place).orElse("-"),
        Integer.toString(glideSeconds),
        bit(hidden));
  }

  /**
   * Reads a marker written by {@link #encode}.
   *
   * @throws IllegalArgumentException when {@code marker} is not one
   */
  public static Grounding decode(String marker) {
    var parts = marker.split(FIELDS, -1);
    if (parts.length != PARTS || !VERSION.equals(parts[0])) {
      throw new IllegalArgumentException("not a flight marker: " + marker);
    }
    return new Grounding(
        parts[1],
        flag(parts[2], marker),
        flag(parts[3], marker),
        "-".equals(parts[4]) ? Optional.empty() : Optional.of(place(parts[4], marker)),
        Integer.parseInt(parts[5]),
        flag(parts[6], marker));
  }

  private static String bit(boolean value) {
    return value ? "1" : "0";
  }

  private static boolean flag(String text, String marker) {
    return switch (text) {
      case "1" -> true;
      case "0" -> false;
      default -> throw new IllegalArgumentException("not a flight marker: " + marker);
    };
  }

  private static String place(Place place) {
    var at = place.position();
    return String.join(
        ",",
        place.world(),
        number(at.x()),
        number(at.y()),
        number(at.z()),
        number(place.yaw()),
        number(place.pitch()));
  }

  private static String number(double value) {
    return String.format(Locale.ROOT, "%.4f", value);
  }

  private static Place place(String text, String marker) {
    var parts = text.split(",", -1);
    if (parts.length != PLACE_PARTS) {
      throw new IllegalArgumentException("not a flight marker: " + marker);
    }
    return new Place(
        parts[0],
        new Vec3(
            Double.parseDouble(parts[1]),
            Double.parseDouble(parts[2]),
            Double.parseDouble(parts[3])),
        Float.parseFloat(parts[4]),
        Float.parseFloat(parts[5]));
  }
}
