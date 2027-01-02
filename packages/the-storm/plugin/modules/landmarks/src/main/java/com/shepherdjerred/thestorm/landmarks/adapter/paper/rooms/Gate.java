package com.shepherdjerred.thestorm.landmarks.adapter.paper.rooms;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.stream.Stream;
import org.bukkit.Material;
import org.bukkit.Sound;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Player;

/**
 * Bars across a doorway. Only players see them: no block of the building changes, so a crash leaves
 * nothing shut.
 */
final class Gate {
  /** Players this near see the bars. */
  private static final double SEEN = 24;

  private static final BlockData BARS = Material.IRON_BARS.createBlockData();

  private final List<Spot> cells;
  private final Scene scene;
  private final Set<Player> seeing = new HashSet<>();

  /**
   * Shut from the first tick.
   *
   * @param feet the lower cells of the doorway; none for a room without a gate
   */
  Gate(List<Spot> feet, Scene scene) {
    cells = feet.stream().flatMap(spot -> Stream.of(spot, spot.plus(0, 1, 0))).toList();
    this.scene = scene;
  }

  /** Shows the bars again and again: a click on them makes the server send the real block. */
  void tick() {
    if (cells.isEmpty() || !scene.beat(2)) return;
    for (var player : scene.fighters()) {
      if (Scene.at(player).distance(cells.getFirst()) > SEEN) continue;
      cells.forEach(cell -> player.sendBlockChange(scene.location(cell), BARS));
      seeing.add(player);
    }
  }

  void open() {
    for (var player : seeing) {
      if (!player.isOnline()) continue;
      for (var cell : cells) {
        var at = scene.location(cell);
        player.sendBlockChange(at, at.getBlock().getBlockData());
      }
    }
    if (!seeing.isEmpty()) scene.sound(cells.getFirst(), Sound.BLOCK_IRON_DOOR_OPEN, 0.7F);
    seeing.clear();
  }
}
