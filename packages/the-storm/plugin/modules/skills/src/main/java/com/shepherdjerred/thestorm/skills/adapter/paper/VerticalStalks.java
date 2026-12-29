package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.app.BlockPosition;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.inventory.ItemStack;

/** Captures vertical stalk blocks synchronously on the main thread before async DB checks. */
final class VerticalStalks {

  record Segment(
      BlockPosition position, Material material, Location location, List<ItemStack> drops) {}

  private VerticalStalks() {}

  /**
   * Scans up to {@code maxScan} consecutive same-material stalk blocks directly above {@code
   * origin}.
   */
  static List<Segment> captureAbove(
      Block origin, ItemStack tool, boolean captureDrops, int maxScan) {
    var material = origin.getType();
    if (!SkillActivities.isVerticalStalk(material)) {
      return List.of();
    }
    int maxHeight = origin.getWorld().getMaxHeight();
    var segments = new ArrayList<Segment>();
    var cursor = origin.getRelative(BlockFace.UP);
    for (int i = 0; i < maxScan && cursor.getY() < maxHeight; i++) {
      if (cursor.getType() != material) {
        break;
      }
      List<ItemStack> drops = captureDrops ? snapshotDrops(cursor, tool) : List.of();
      segments.add(
          new Segment(
              SkillRuntime.position(cursor), material, cursor.getLocation().clone(), drops));
      cursor = cursor.getRelative(BlockFace.UP);
    }
    return List.copyOf(segments);
  }

  static List<ItemStack> snapshotDrops(Block block, ItemStack tool) {
    return block.getDrops(tool).stream().map(ItemStack::clone).toList();
  }
}
