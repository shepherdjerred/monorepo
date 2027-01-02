package com.shepherdjerred.thestorm.skylands.domain.isles;

/**
 * One solid run in a column.
 *
 * @param layer its height
 * @param r how near the coast it is: 0 in the middle of the island, 1 at the edge
 * @param hold how firmly a structure plot owns the column
 */
record Span(Layer layer, Island island, double r, double hold) {
  /** No liquid on top. */
  static final int DRY = Integer.MIN_VALUE;

  /**
   * @param water liquid fills from the top up to here, or {@link #DRY}
   */
  record Layer(int bottom, int top, int water) {}

  int bottom() {
    return layer.bottom();
  }

  int top() {
    return layer.top();
  }

  int water() {
    return layer.water();
  }

  boolean wet() {
    return layer.water() > layer.top();
  }
}
