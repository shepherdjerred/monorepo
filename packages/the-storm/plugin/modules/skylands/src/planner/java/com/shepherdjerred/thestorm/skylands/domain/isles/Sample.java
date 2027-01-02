package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.LinkedHashMap;

/** A box of the finished world in the text format of the authored pieces. */
final class Sample {
  private static final String AIR = "minecraft:air";

  private Sample() {}

  /**
   * @param low the corner with the lowest coordinates
   * @param size blocks along x, y and z
   */
  static String write(Isles isles, Spot low, Spot size) {
    var scene =
        new Scene(isles) {
          @Override
          BlockChunk chunk(int cx, int cz) {
            return chunks.computeIfAbsent(Grid.key(cx, cz), k -> TreeShapes.chunk(isles, cx, cz));
          }
        };
    var palette = new LinkedHashMap<String, Integer>();
    palette.put(AIR, 0);
    var runs = new Runs();
    for (var k = 0; k < size.x() * size.y() * size.z(); k++) {
      var layer = size.x() * size.z();
      var x = low.x() + k % size.x();
      var z = low.z() + k % layer / size.x();
      var b = scene.get(x, low.y() + k / layer, z);
      runs.add(palette.computeIfAbsent(b == null ? AIR : "minecraft:" + b, name -> palette.size()));
    }
    return "sky1\nmin %d %d %d\nsize %d %d %d\nclears 0\npalette %d\n%s\n%s\n"
        .formatted(
            low.x(),
            low.y(),
            low.z(),
            size.x(),
            size.y(),
            size.z(),
            palette.size(),
            String.join("\n", palette.keySet()),
            runs.end());
  }

  /** Equal values in a row, as {@code value*count}. */
  private static final class Runs {
    private final StringBuilder out = new StringBuilder();
    private int value;
    private int count;

    private void add(int next) {
      if (count > 0 && next != value) flush();
      value = next;
      count++;
    }

    private void flush() {
      if (!out.isEmpty()) out.append(' ');
      out.append(value).append('*').append(count);
      count = 0;
    }

    private String end() {
      flush();
      return out.toString();
    }
  }
}
