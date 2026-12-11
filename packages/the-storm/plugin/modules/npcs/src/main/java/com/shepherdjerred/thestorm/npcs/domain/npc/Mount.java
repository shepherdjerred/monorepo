package com.shepherdjerred.thestorm.npcs.domain.npc;

import com.shepherdjerred.thestorm.core.result.Result;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Optional;

/**
 * What an NPC rides, if anything: {@code none}, {@code horse:<color>/<style>/<armor>} or {@code
 * boat:<wood>}.
 */
public sealed interface Mount {

  /** Stands and walks on foot. */
  record None() implements Mount {}

  /** Rides a tamed, saddled horse that can be damaged in combat. */
  record Horse(Color color, Style style, Armor armor) implements Mount {

    public enum Color {
      WHITE,
      CREAMY,
      CHESTNUT,
      BROWN,
      BLACK,
      GRAY,
      DARK_BROWN;

      public String id() {
        return name().toLowerCase(Locale.ROOT);
      }

      public static Optional<Color> byId(String id) {
        return Arrays.stream(values()).filter(value -> value.id().equals(id)).findFirst();
      }
    }

    public enum Style {
      NONE,
      WHITE,
      WHITEFIELD,
      WHITE_DOTS,
      BLACK_DOTS;

      public String id() {
        return name().toLowerCase(Locale.ROOT);
      }

      public static Optional<Style> byId(String id) {
        return Arrays.stream(values()).filter(value -> value.id().equals(id)).findFirst();
      }
    }

    public enum Armor {
      NONE,
      LEATHER,
      IRON,
      GOLD,
      DIAMOND;

      public String id() {
        return name().toLowerCase(Locale.ROOT);
      }

      public static Optional<Armor> byId(String id) {
        return Arrays.stream(values()).filter(value -> value.id().equals(id)).findFirst();
      }
    }
  }

  /** Rides a stationary boat or bamboo raft anchored at its home spot. */
  record Boat(Wood wood) implements Mount {

    public enum Wood {
      OAK,
      SPRUCE,
      BIRCH,
      JUNGLE,
      ACACIA,
      DARK_OAK,
      MANGROVE,
      CHERRY,
      PALE_OAK,
      BAMBOO;

      public String id() {
        return name().toLowerCase(Locale.ROOT);
      }

      public static Optional<Wood> byId(String id) {
        return Arrays.stream(values()).filter(value -> value.id().equals(id)).findFirst();
      }
    }
  }

  /** Canonical content spelling, used for fingerprinting and diagnostics. */
  default String describe() {
    return switch (this) {
      case None() -> "none";
      case Horse(var color, var style, var armor) ->
          "horse:" + color.id() + "/" + style.id() + "/" + armor.id();
      case Boat(var wood) -> "boat:" + wood.id();
    };
  }

  /** Parses one mount specification from content YAML. */
  static Result<Mount, String> parse(String spec) {
    if ("none".equals(spec)) {
      return Result.ok(new None());
    }
    if (spec.startsWith("horse:")) {
      return parseHorse(spec.substring("horse:".length()));
    }
    if (spec.startsWith("boat:")) {
      return parseBoat(spec.substring("boat:".length()));
    }
    return Result.err("mount must be none, horse:<color>/<style>/<armor> or boat:<wood>: " + spec);
  }

  private static Result<Mount, String> parseHorse(String spec) {
    var parts = spec.split("/", -1);
    if (parts.length != 3) {
      return Result.err("write horse:<color>/<style>/<armor>: horse:" + spec);
    }
    var color = Horse.Color.byId(parts[0]);
    if (color.isEmpty()) {
      return Result.err(
          "unknown horse color " + parts[0] + "; one of " + ids(Horse.Color.values()));
    }
    var style = Horse.Style.byId(parts[1]);
    if (style.isEmpty()) {
      return Result.err(
          "unknown horse style " + parts[1] + "; one of " + ids(Horse.Style.values()));
    }
    var armor = Horse.Armor.byId(parts[2]);
    if (armor.isEmpty()) {
      return Result.err(
          "unknown horse armor " + parts[2] + "; one of " + ids(Horse.Armor.values()));
    }
    return Result.ok(new Horse(color.get(), style.get(), armor.get()));
  }

  private static Result<Mount, String> parseBoat(String spec) {
    return Boat.Wood.byId(spec)
        .<Result<Mount, String>>map(wood -> Result.ok(new Boat(wood)))
        .orElseGet(
            () -> Result.err("unknown boat wood " + spec + "; one of " + ids(Boat.Wood.values())));
  }

  private static List<String> ids(Enum<?>[] values) {
    return Arrays.stream(values).map(value -> value.name().toLowerCase(Locale.ROOT)).toList();
  }
}
