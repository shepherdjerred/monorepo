package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.awt.BasicStroke;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.util.EnumMap;
import java.util.Map;
import java.util.stream.IntStream;

/** The whole world from above: biomes, heights, the road, bridges and structures. */
final class MapPicture {
  private static final int SIZE = 1400;

  /** Blocks from the middle to the edge of the picture. */
  private static final int HALF = 3000;

  private static final double SCALE = 2.0 * HALF / SIZE;

  private static final int SKY = 0x16202e;
  private static final int RING = 0x4a5a70;
  private static final int WATER = 0x3f6fd8;
  private static final int LAVA = 0xff6a10;
  private static final Color PAVED = new Color(0xfff2c0);
  private static final Color BROKEN = new Color(0xa08060);

  /** Colours most maps use, in the order of the biomes. */
  private static final int[] BIOMES = {
    0x8db360, 0xb5db61, 0x056621, 0x2d8e49, 0x307444, 0x40511a, 0xff91c8, 0x60a445, 0x537b09,
    0x8fb03e, 0x768e14, 0x67352b, 0x4c6156, 0xffffff, 0xb4dcdc, 0x88bbbb, 0x31554a, 0x0b6659,
    0x596651, 0xfa9418, 0xd94515, 0xb09765, 0xbdb25f, 0xe5da87, 0x597d72, 0x789878, 0x589c6c,
    0xb9b9b9, 0x7b8f74, 0xff00ff
  };

  private final IslesPlan plan;
  private final Ground ground;
  private final Map<IsleBiome, Integer> biomes = new EnumMap<>(IsleBiome.class);
  private final BufferedImage image = new BufferedImage(SIZE, SIZE, BufferedImage.TYPE_INT_RGB);

  private MapPicture(Isles isles) {
    plan = isles.plan();
    ground = isles.ground();
    for (var b : IsleBiome.values()) biomes.put(b, BIOMES[biomes.size()]);
  }

  static BufferedImage draw(Isles isles) {
    var map = new MapPicture(isles);
    map.land();
    map.marks();
    return map.image;
  }

  private void land() {
    IntStream.range(0, SIZE)
        .parallel()
        .forEach(j -> {
          for (var i = 0; i < SIZE; i++) {
            image.setRGB(i, j, color((int) (i * SCALE - HALF), (int) (j * SCALE - HALF)));
          }
        });
  }

  private int color(int x, int z) {
    var s = ground.highest(x, z);
    if (s == null) return ring(Math.hypot(x, z)) ? RING : SKY;
    var o = ground.highest(x - 4, z - 4);
    var slope = o == null ? .1 : Math.clamp((s.top() - o.top()) * .05, -.25, .25);
    return Colors.shade(color(s, x, z), Math.clamp(.62 + s.top() / 420.0 + slope, .35, 1.3));
  }

  private int color(Span s, int x, int z) {
    if (s.wet()) return s.island().lava ? LAVA : WATER;
    return biomes.getOrDefault(ground.biomes.biome(s.island(), x, z), 0);
  }

  /** Where one ring of islands ends and the next begins. */
  private static boolean ring(double d) {
    return Math.abs(d - 500) < 5 || Math.abs(d - 1500) < 5 || Math.abs(d - HALF + 5) < 5;
  }

  private static int pixel(double at) {
    return (int) ((at + HALF) / SCALE);
  }

  private void marks() {
    var g = image.createGraphics();
    g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
    g.setColor(PAVED);
    for (var b : plan.road().boxes()) road(g, b);
    g.setStroke(new BasicStroke(3));
    for (var s : plan.built().structures()) {
      var site = s.site();
      if (site.kind() != Kind.GREAT_BRIDGE) continue;
      g.setColor(site.floor() == 0 ? PAVED : BROKEN);
      g.drawLine(pixel(site.x()), pixel(site.z()), pixel(site.ex()), pixel(site.ez()));
    }
    for (var s : plan.built().structures()) mark(g, s.site());
    g.dispose();
  }

  private void road(Graphics2D g, Bounds b) {
    for (var x = b.low().x(); x <= b.high().x(); x++) {
      for (var z = b.low().z(); z <= b.high().z(); z++) {
        if (plan.road().at(x, z) != null) g.fillRect(pixel(x), pixel(z), 2, 2);
      }
    }
  }

  private static void mark(Graphics2D g, Site s) {
    var r = 5;
    var color = Color.YELLOW;
    if (s.kind().landmark()) {
      r = 8;
      color = Color.RED;
    } else if (s.kind().find()) {
      r = 2;
      color = Color.WHITE;
    }
    g.setColor(Color.BLACK);
    g.fillOval(pixel(s.x()) - r - 1, pixel(s.z()) - r - 1, 2 * r + 2, 2 * r + 2);
    g.setColor(color);
    g.fillOval(pixel(s.x()) - r, pixel(s.z()) - r, 2 * r, 2 * r);
  }
}
