package com.shepherdjerred.thestorm.landmarks.domain;

import java.util.List;

/**
 * Where a site ends. Mobs of its event never get out.
 *
 * @param boxes the boxes of its building
 */
public record Bounds(List<Box> boxes) {
  public Bounds {
    boxes = List.copyOf(boxes);
  }

  /** One box, from the lowest corner up to where the next block would begin. */
  public record Box(Spot low, Spot high) {

    boolean holds(Spot at) {
      return at.x() >= low.x()
          && at.x() < high.x()
          && at.y() >= low.y()
          && at.y() < high.y()
          && at.z() >= low.z()
          && at.z() < high.z();
    }
  }

  public boolean holds(Spot at) {
    return boxes.stream().anyMatch(box -> box.holds(at));
  }
}
