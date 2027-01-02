package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.Arrays;
import java.util.List;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/** What the planner knows about the shape and light of block states. */
final class Shapes {
  static final String AIR = "air";

  /** Hidden light, dim enough not to show. */
  static final String LIGHT = "light[level=8]";

  /** The six cells around one. */
  static final List<Spot> NEAR =
      List.of(
          new Spot(1, 0, 0),
          new Spot(-1, 0, 0),
          new Spot(0, 0, 1),
          new Spot(0, 0, -1),
          new Spot(0, 1, 0),
          new Spot(0, -1, 0));

  private static final Pattern THIN =
      Pattern.compile(
          "light|vine|.*carpet|.*lantern|.*chain|.*slab|.*stairs|.*_wall|.*fence|.*bars|.*pane"
              + "|ladder|.*vines.*|hanging_roots|spore_blossom|.*petals|short_grass|fern"
              + "|.*blossom|.*azalea|vault|.*_bed|snow|.*pot|glow_lichen|.*rod|.*sign");

  private static final Pattern PASSABLE =
      Pattern.compile(
          "light|ladder|snow|.*vine.*|.*carpet|hanging_roots|.*petals|fern|large_fern"
              + "|.*(tulip|bush|orchid|blossom|lily|daisy|sunflower|lilac|peony|allium|bluet"
              + "|cornflower|dandelion|poppy|mushroom|sapling|sugar_cane)"
              + "|water|seagrass|pumpkin_stem");

  private Shapes() {}

  static String name(String state) {
    var open = state.indexOf('[');
    return open < 0 ? state : state.substring(0, open);
  }

  static boolean air(@Nullable String state) {
    return state == null || state.equals(AIR);
  }

  static boolean light(String state) {
    return state.startsWith("light[");
  }

  /** Blocks without a full solid shape. */
  static boolean thin(@Nullable String state) {
    return state == null || state.equals(AIR) || THIN.matcher(name(state)).matches();
  }

  /** How much light it gives. */
  static int glow(String state) {
    if (light(state)) return 8;
    if (state.startsWith("soul_lantern")) return 10;
    if (state.contains("froglight") || name(state).endsWith("lantern")) return 15;
    return state.contains("berries=true") ? 14 : 0;
  }

  /** Height to stand on: 1 for a full block, 0 for one to pass through, over 1 for a wall. */
  static double tall(@Nullable String state) {
    if (state == null) return 0;
    var name = name(state);
    if (name.endsWith("_slab")) return high(state, "type=top", "type=double");
    if (name.endsWith("_wall") || name.endsWith("fence")) return 1.5;
    if (name.endsWith("_bed")) return .56;
    if (name.endsWith("stairs")) return high(state, "half=top");
    if (name.endsWith("lantern") || name.endsWith("trapdoor") || name.endsWith("candle")) return .5;
    var grass = name.contains("grass") && !name.contains("block");
    return grass || PASSABLE.matcher(name).matches() ? 0 : 1;
  }

  /** 1 in any of these forms, otherwise half a block. */
  private static double high(String state, String... forms) {
    return Arrays.stream(forms).anyMatch(state::contains) ? 1 : .5;
  }

  static boolean full(@Nullable String state) {
    return state != null && !thin(state) && tall(state) == 1;
  }

  static boolean wet(@Nullable String state) {
    return state != null && (state.contains("water") || state.startsWith("seagrass"));
  }
}
