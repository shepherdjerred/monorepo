package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.HashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The finished world around one structure, as somebody on foot finds it. */
class Scene {
  final Isles isles;
  final Map<Long, BlockChunk> chunks = new HashMap<>();

  Scene(Isles isles) {
    this.isles = isles;
  }

  BlockChunk chunk(int cx, int cz) {
    return chunks.computeIfAbsent(Grid.key(cx, cz), k -> isles.chunk(cx, cz));
  }

  @Nullable String get(int x, int y, int z) {
    var block = chunk(x >> 4, z >> 4).get(x, y, z);
    return block == null ? null : block.state();
  }

  @Nullable String get(Spot at) {
    return get(at.x(), at.y(), at.z());
  }

  double tall(int x, int y, int z) {
    return Shapes.tall(get(x, y, z));
  }

  /** Height of somebody's feet in half blocks when they can stand in a cell, or -1. */
  int stand(int x, int y, int z) {
    var in = tall(x, y, z);
    if (in > .6 || tall(x, y + 1, z) > 0) return -1;
    if (in > 0) return tall(x, y + 2, z) > 0 ? -1 : 2 * y + 1;
    return tall(x, y - 1, z) == 1 ? 2 * y : -1;
  }

  /** Whether somebody can stand flat on the block below. */
  boolean level(int x, int y, int z) {
    return stand(x, y, z) == 2 * y;
  }
}
