package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.regex.Pattern;
import javax.imageio.ImageIO;

/** The average colour of each block, tinted the way the game tints plants and water. */
final class Colors {
  private static final int UNKNOWN = 0x9a8f80;
  private static final String IMAGE = ".png";

  private static final List<String> SIDES =
      List.of("_top", "", "_still", "_side", "_front", "_end");

  /** What the block that something is made from may be called. */
  private static final List<String> SOURCES =
      List.of("", "_planks", "s", "_block", "_wool", "_log", "_top", "_side");

  private static final Pattern COATED = Pattern.compile("^(waxed|infested)_");
  private static final Pattern SMOOTH = Pattern.compile("^smooth_(?=sand|red_sand|quartz)");
  private static final Pattern MADE =
      Pattern.compile(
          "_(stairs|slab|wall|fence|fence_gate|trapdoor|pressure_plate|button|carpet|pane|bed"
              + "|banner|wall_banner|wood|hanging_sign|sign)$");

  /** Textures that the game tints, and with what. */
  private record Tint(Pattern name, double red, double green, double blue) {
    Tint(String name, double red, double green, double blue) {
      this(Pattern.compile(name), red, green, blue);
    }
  }

  private static final List<Tint> TINTS =
      List.of(
          new Tint(
              "(grass_block_top|short_grass|fern|large_fern|tall_grass|sugar_cane).*",
              .57,
              .74,
              .35),
          new Tint("spruce_leaves", .38, .6, .38),
          new Tint("birch_leaves", .5, .65, .33),
          new Tint("vine|(oak|jungle|acacia|mangrove|dark_oak)_leaves", .47, .67, .18),
          new Tint("lily_pad", .13, .5, .19),
          new Tint("water.*", .3, .5, .95),
          new Tint(".*", 1, 1, 1));

  private final Map<String, Integer> textures = new HashMap<>();
  private final ConcurrentMap<String, Integer> known = new ConcurrentHashMap<>();

  /**
   * @param textures the block textures of a client, which Mojang does not let us ship
   */
  Colors(Path textures) throws IOException {
    try (var files = Files.newDirectoryStream(textures, "*" + IMAGE)) {
      for (var file : files) {
        var image = ImageIO.read(file.toFile());
        if (image == null) throw new IOException("Not a picture: " + file);
        var name = file.toFile().getName();
        add(name.substring(0, name.length() - IMAGE.length()), image);
      }
    }
    if (this.textures.isEmpty()) throw new IOException("No block textures in " + textures);
  }

  private void add(String name, BufferedImage image) {
    var sum = new double[3];
    var seen = 0;
    for (var k = 0; k < image.getWidth() * image.getHeight(); k++) {
      var c = image.getRGB(k % image.getWidth(), k / image.getWidth());
      if (c >>> 24 < 40) continue;
      for (var part = 0; part < 3; part++) sum[part] += (c >> (16 - 8 * part)) & 255;
      seen++;
    }
    if (seen == 0) return;
    for (var t : TINTS) {
      if (!t.name().matcher(name).matches()) continue;
      var red = (int) (sum[0] / seen * t.red());
      var green = (int) (sum[1] / seen * t.green());
      var blue = (int) (sum[2] / seen * t.blue());
      textures.put(name, red << 16 | green << 8 | blue);
      return;
    }
  }

  int of(Block block) {
    return known.computeIfAbsent(block.name(), this::find);
  }

  private int find(String name) {
    for (var side : SIDES) {
      var color = textures.get(name + side);
      if (color != null) return color;
    }
    var plain = SMOOTH.matcher(COATED.matcher(name).replaceAll("")).replaceAll("");
    var source = MADE.matcher(plain).replaceAll("");
    for (var end : SOURCES) {
      var color = textures.get(source + end);
      if (color != null) return color;
    }
    return UNKNOWN;
  }

  /** Lighter or darker. */
  static int shade(int color, double light) {
    var out = 0;
    for (var part = 16; part >= 0; part -= 8) {
      out |= (int) Math.min(255, (color >> part & 255) * light) << part;
    }
    return out;
  }

  /**
   * @param share of the second color
   */
  static int mix(int a, int b, double share) {
    var out = 0;
    for (var part = 16; part >= 0; part -= 8) {
      var mixed = (a >> part & 255) * (1 - share) + (b >> part & 255) * share;
      out |= (int) Math.min(255, mixed) << part;
    }
    return out;
  }
}
