package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.List;
import java.util.StringJoiner;
import java.util.TreeMap;

/** Clockwise quarter turns from facing south: 0 south, 1 west, 2 north, 3 east. */
final class Turn {
  private static final int[] DX = {0, -1, 0, 1};
  private static final int[] DZ = {1, 0, -1, 0};

  /** The four sides, in turn order. */
  static final List<String> COMPASS = List.of("south", "west", "north", "east");

  private Turn() {}

  /** East-west step of a turn's front. */
  static int dx(int turn) {
    return DX[turn];
  }

  /** North-south step of a turn's front. */
  static int dz(int turn) {
    return DZ[turn];
  }

  /** East-west part of a local offset once turned. */
  static int x(int x, int z, int turn) {
    return switch (turn) {
      case 0 -> x;
      case 1 -> -z;
      case 2 -> -x;
      default -> z;
    };
  }

  /** North-south part of a local offset once turned. */
  static int z(int x, int z, int turn) {
    return switch (turn) {
      case 0 -> z;
      case 1 -> x;
      case 2 -> -z;
      default -> -x;
    };
  }

  /** Rewrites the directional properties of a block state. */
  static String state(String state, int turn) {
    var open = state.indexOf('[');
    if (turn == 0 || open < 0) return state;
    var turned = new TreeMap<String, String>();
    for (var property : state.substring(open + 1, state.length() - 1).split(",", -1)) {
      var equals = property.indexOf('=');
      var key = property.substring(0, equals);
      var value = property.substring(equals + 1);
      turned.put(
          COMPASS.contains(key) ? side(key, turn) : key,
          value(new Property(key, value, state.contains("rail")), turn));
    }
    var out = new StringJoiner(",", state.substring(0, open) + "[", "]");
    turned.forEach((key, value) -> out.add(key + "=" + value));
    return out.toString();
  }

  private record Property(String key, String value, boolean rail) {}

  private static String value(Property p, int turn) {
    var value = p.value();
    return switch (p.key()) {
      case "facing" -> COMPASS.contains(value) ? side(value, turn) : value;
      case "axis" -> turn % 2 == 1 ? axis(value) : value;
      case "rotation" -> String.valueOf((Integer.parseInt(value) + 4 * turn) % 16);
      case "shape" -> p.rail() ? rail(value, turn) : value;
      default -> value;
    };
  }

  private static String side(String side, int turn) {
    return COMPASS.get((COMPASS.indexOf(side) + turn) % 4);
  }

  private static String axis(String axis) {
    return switch (axis) {
      case "x" -> "z";
      case "z" -> "x";
      default -> axis;
    };
  }

  private static String rail(String shape, int turn) {
    var out = shape;
    for (var k = 0; k < turn; k++) {
      out =
          switch (out) {
            case "north_south" -> "east_west";
            case "east_west" -> "north_south";
            case "ascending_south" -> "ascending_west";
            case "ascending_west" -> "ascending_north";
            case "ascending_north" -> "ascending_east";
            case "ascending_east" -> "ascending_south";
            case "south_east" -> "south_west";
            case "south_west" -> "north_west";
            case "north_west" -> "north_east";
            case "north_east" -> "south_east";
            default -> throw new IllegalArgumentException("Unknown rail shape " + out);
          };
    }
    return out;
  }
}
