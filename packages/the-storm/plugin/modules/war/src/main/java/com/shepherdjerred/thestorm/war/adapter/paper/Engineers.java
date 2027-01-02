package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.war.domain.Side;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Sound;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.LivingEntity;
import org.bukkit.util.BoundingBox;

/**
 * Automatons that build. They put back ground that blasts took away, which is what the others'
 * routes lead over, and set up turrets where their side holds the front and it is quiet.
 */
final class Engineers {

  private static final double REACH = 6;

  /** How many blocks one lays in each of the war's steps. */
  private static final int BLOCKS_PER_STEP = 3;

  private static final double TURRET_REST = 40;
  private static final double QUIET = 12;
  private static final double TURRET_SPACING = 12;
  private static final List<BlockFace> SIDES =
      List.of(BlockFace.NORTH, BlockFace.EAST, BlockFace.SOUTH, BlockFace.WEST);

  private final Ranks ranks;
  private final Turrets turrets;
  private final Works works;
  private final Map<Block, BlockData> holes = new LinkedHashMap<>();
  private final Map<UUID, Double> rests = new HashMap<>();
  private int laid;
  private int built;

  Engineers(Ranks ranks, Turrets turrets, Works works) {
    this.ranks = ranks;
    this.turrets = turrets;
    this.works = works;
  }

  /** A blast is about to take {@code blocks}; those somebody could stand on are to be put back. */
  void lost(List<Block> blocks) {
    for (var block : blocks) {
      if (block.getType() != Material.DISPENSER
          && block.isSolid()
          && block.getRelative(BlockFace.UP).isPassable()) {
        holes.putIfAbsent(block, block.getBlockData());
      }
    }
  }

  int laid() {
    return laid;
  }

  int built() {
    return built;
  }

  int holes() {
    return holes.size();
  }

  void step(LivingEntity engineer, Side side, boolean front, double seconds) {
    if (repair(engineer)) return;
    var id = engineer.getUniqueId();
    var rest = rests.getOrDefault(id, TURRET_REST / 2) - seconds;
    rests.put(id, Math.max(0, rest));
    if (rest > 0 || !front || !wanted(engineer, side)) return;
    for (var face : SIDES) {
      var block = engineer.getLocation().getBlock().getRelative(face);
      if (block.getRelative(BlockFace.DOWN).isSolid() && turrets.place(side, block)) {
        built++;
        rests.put(id, TURRET_REST);
        return;
      }
    }
  }

  private boolean wanted(LivingEntity engineer, Side side) {
    var at = engineer.getLocation();
    return turrets.room(side)
        && !turrets.near(side, at, TURRET_SPACING)
        && ranks.nearestFoe(side, at, QUIET).isEmpty();
  }

  /** Lays the nearest missing ground within reach; whether there was any. */
  private boolean repair(LivingEntity engineer) {
    holes.keySet().removeIf(block -> !block.isPassable());
    var at = engineer.getLocation();
    var near =
        holes.keySet().stream()
            .filter(hole -> distance(hole, at) <= REACH * REACH)
            .filter(Engineers::free)
            .sorted(Comparator.comparingDouble(hole -> distance(hole, at)))
            .limit(BLOCKS_PER_STEP)
            .toList();
    for (var hole : near) {
      var before = holes.remove(hole);
      if (before == null) continue;
      // Stairs and slabs keep their shape, because routes were worked out for it.
      works.set(
          hole, before.isOccluding() ? Material.COBBLESTONE.createBlockData() : before, false);
      laid++;
    }
    if (near.isEmpty()) return false;
    engineer.swingMainHand();
    at.getWorld().playSound(at, Sound.BLOCK_STONE_PLACE, 0.8F, 1);
    return true;
  }

  private static double distance(Block block, Location at) {
    return block.getLocation().add(0.5, 0.5, 0.5).distanceSquared(at);
  }

  /** Whether nobody is standing where {@code block} would go. */
  private static boolean free(Block block) {
    return block
        .getWorld()
        .getNearbyEntities(BoundingBox.of(block), LivingEntity.class::isInstance)
        .isEmpty();
  }
}
