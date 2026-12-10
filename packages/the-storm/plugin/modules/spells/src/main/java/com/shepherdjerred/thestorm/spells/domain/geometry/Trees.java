package com.shepherdjerred.thestorm.spells.domain.geometry;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;

/** The shape of a spell's temporary tree (Yggdrasil): a trunk under a domed canopy. */
public final class Trees {

  private Trees() {}

  /**
   * One tree.
   *
   * @param trunk the trunk's positions, bottom first
   * @param canopy the canopy's positions, nearest the crown first; never a trunk position
   * @param crown the top of the trunk, where the canopy centres
   */
  public record Tree(List<BlockPos> trunk, List<BlockPos> canopy, BlockPos crown) {
    public Tree {
      trunk = List.copyOf(trunk);
      canopy = List.copyOf(canopy);
    }
  }

  /**
   * A tree standing on {@code base} (the trunk's lowest block): {@code height} logs tall, under a
   * dome of leaves of {@code canopyRadius} around the top of the trunk that hangs one block below
   * it.
   */
  public static Tree grow(BlockPos base, int height, int canopyRadius) {
    if (height < 1 || canopyRadius < 1) {
      throw new IllegalArgumentException("a tree needs a trunk and a canopy");
    }
    var trunk = new ArrayList<BlockPos>();
    for (var up = 0; up < height; up++) {
      trunk.add(base.offset(0, up, 0));
    }
    var crown = trunk.getLast();
    var logs = new HashSet<>(trunk);
    var canopy =
        Shapes.ball(crown, canopyRadius).stream()
            .filter(pos -> pos.y() >= crown.y() - 1)
            .filter(pos -> !logs.contains(pos))
            .toList();
    return new Tree(trunk, canopy, crown);
  }
}
