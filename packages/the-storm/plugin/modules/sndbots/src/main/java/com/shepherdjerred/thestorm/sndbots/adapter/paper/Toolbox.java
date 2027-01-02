package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.work.BreakTime;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.bukkit.Material;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Player;

/** The tools a body carries, and how long each block takes with the best of them. */
final class Toolbox {

  /** What a war could not put back, or no army should get through. */
  private static final Set<Material> SOLID = Set.of(Material.OBSIDIAN, Material.CRYING_OBSIDIAN);

  private static final int HOTBAR = 9;

  /** The best tool for a block, or {@link Material#AIR} for the bare hand, and what it does. */
  record Choice(Material tool, int ticks) {}

  private final Masonry masonry;
  private final Set<Material> tools;
  private final Map<BlockData, Choice> choices = new ConcurrentHashMap<>();

  Toolbox(Masonry masonry, Set<Material> tools) {
    this.masonry = masonry;
    this.tools = Set.copyOf(tools);
  }

  static boolean isTool(Material type) {
    var name = type.name();
    return name.endsWith("_PICKAXE") || name.endsWith("_SHOVEL") || name.endsWith("_AXE");
  }

  /** The tools in {@code body}'s hotbar. */
  static Set<Material> carried(Player body) {
    var carried = new HashSet<Material>();
    for (var slot = 0; slot < HOTBAR; slot++) {
      var item = body.getInventory().getItem(slot);
      if (item != null && isTool(item.getType())) carried.add(item.getType());
    }
    return carried;
  }

  /** What to break {@code data} with. Any thread may ask. */
  Choice best(BlockData data) {
    return choices.computeIfAbsent(data, this::choose);
  }

  private Choice choose(BlockData data) {
    var type = data.getMaterial();
    if (SOLID.contains(type) || masonry.holds(type)) {
      return new Choice(Material.AIR, BlockWork.UNBREAKABLE);
    }
    var best = Material.AIR;
    var most = masonry.perTick(data, best);
    for (var tool : tools.stream().sorted().toList()) {
      var share = masonry.perTick(data, tool);
      if (share > most) {
        best = tool;
        most = share;
      }
    }
    return new Choice(best, BreakTime.ticks(most));
  }

  /** The hotbar slot {@code body} has {@code tool} in. */
  static int slot(Player body, Material tool) {
    for (var slot : List.of(0, 1, 2, 3, 4, 5, 6, 7, 8)) {
      var item = body.getInventory().getItem(slot);
      if (item != null && item.getType() == tool) return slot;
    }
    throw new IllegalStateException(body.getName() + " no longer has its " + tool);
  }
}
