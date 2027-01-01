package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Finds the large things near a place. Each is listed in every square it touches. */
final class Grid<T> {
  private static final int SIZE = 128;
  private final Map<Long, List<T>> squares = new HashMap<>();

  /** One number for a pair of horizontal coordinates. */
  static long key(int x, int z) {
    return ((long) x << 32) ^ (z & 0xffffffffL);
  }

  static int keyX(long key) {
    return (int) (key >> 32);
  }

  static int keyZ(long key) {
    return (int) key;
  }

  static int square(double v) {
    return Noise.fl(v / SIZE);
  }

  /** A box on the map. */
  record Box(double x0, double z0, double x1, double z1) {}

  void add(T value, Box box) {
    for (var x = square(box.x0()); x <= square(box.x1()); x++) {
      for (var z = square(box.z0()); z <= square(box.z1()); z++) {
        squares.computeIfAbsent(key(x, z), k -> new ArrayList<>()).add(value);
      }
    }
  }

  void clear() {
    squares.clear();
  }

  /** What may reach a column, in the order it was added. */
  List<T> at(int x, int z) {
    return in(Math.floorDiv(x, SIZE), Math.floorDiv(z, SIZE));
  }

  List<T> in(int squareX, int squareZ) {
    return squares.getOrDefault(key(squareX, squareZ), List.of());
  }
}
