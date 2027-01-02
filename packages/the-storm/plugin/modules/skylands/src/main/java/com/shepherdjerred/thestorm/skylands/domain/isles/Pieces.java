package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Every authored building, by name, such as {@code hermit-hut/main-2}. They are packed as one text:
 * a header, then each export exactly as the structure tool writes it, under its name.
 */
final class Pieces {
  static final int VERSION = 1;

  private final Map<String, Piece> all;

  private Pieces(Map<String, Piece> all) {
    this.all = Map.copyOf(all);
  }

  static Pieces read(Words in) {
    in.expect("isles-pieces");
    in.expect(Integer.toString(VERSION));
    var count = in.integer();
    var all = new HashMap<String, Piece>();
    for (var k = 0; k < count; k++) {
      in.expect("piece");
      var name = in.next();
      if (all.put(name, piece(in)) != null) throw new IllegalArgumentException("Twice: " + name);
    }
    in.end();
    return new Pieces(all);
  }

  private static Piece piece(Words in) {
    in.expect("sky1");
    in.expect("min");
    var low = in.spot();
    in.expect("size");
    var box = new Piece.Box(low, in.spot());
    var clears = new ArrayList<Piece.Box>();
    for (var k = in.count("clears"); k > 0; k--) clears.add(new Piece.Box(in.spot(), in.spot()));
    var named = new ArrayList<Piece.Named>();
    if (in.follows("spots")) {
      for (var k = in.count("spots"); k > 0; k--) named.add(new Piece.Named(in.next(), in.spot()));
    }
    var palette = new ArrayList<String>();
    for (var k = in.count("palette"); k > 0; k--) palette.add(state(in.next()));
    var cells = new short[box.volume()];
    in.runs(cells.length, 0, (from, to, value) -> Arrays.fill(cells, from, to, (short) value));
    return new Piece(box, new Piece.Marks(clears, named), palette, cells);
  }

  private static String state(String raw) {
    var namespace = "minecraft:";
    if (!raw.startsWith(namespace)) throw new IllegalArgumentException("Not a block: " + raw);
    return raw.substring(namespace.length());
  }

  Piece get(String name) {
    var piece = all.get(name);
    if (piece == null) throw new IllegalArgumentException("No piece named " + name);
    return piece;
  }

  List<String> names() {
    return all.keySet().stream().sorted().toList();
  }
}
