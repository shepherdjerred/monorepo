package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.world.AuditedBlockChanges;
import com.shepherdjerred.thestorm.core.world.PlacedBlocks;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.GlassBreak;
import java.util.EnumSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.random.RandomGenerator;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.Tag;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.entity.Enemy;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.CreatureSpawnEvent.SpawnReason;
import org.bukkit.event.entity.EntityDeathEvent;

/**
 * Skyglass from the glass Skylands grew and from its mobs. Glass a player or a mechanism put there
 * gives none: a silk-touched block would otherwise pay again each time it is placed.
 */
final class SkyglassListener implements Listener {

  /** Mobs a player can make on demand, and what such mobs turn into. */
  private static final Set<SpawnReason> MADE =
      EnumSet.of(
          SpawnReason.SPAWNER,
          SpawnReason.TRIAL_SPAWNER,
          SpawnReason.SPAWNER_EGG,
          SpawnReason.DISPENSE_EGG,
          SpawnReason.COMMAND,
          SpawnReason.BUILD_WITHER,
          SpawnReason.INFECTION,
          SpawnReason.DROWNED);

  private final GearRuntime runtime;
  private final GearItems items;
  private final PlacedBlocks placed;
  private final Odds odds;
  private final Material glass;

  /** What a mob's drop depends on. */
  record Odds(MobLevels levels, RandomGenerator random) {}

  SkyglassListener(GearRuntime runtime, GearItems items, PlacedBlocks placed, Odds odds) {
    this.runtime = runtime;
    this.items = items;
    this.placed = placed;
    this.odds = odds;
    this.glass =
        Objects.requireNonNull(
            Material.matchMaterial(runtime.config().skylands().glass().block()),
            "skygear.json: unknown glass block");
  }

  private boolean holdsSkyglass(World world, Material material) {
    return material == glass && runtime.inSkylands(world);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPlace(BlockPlaceEvent event) {
    var block = event.getBlockPlaced();
    if (holdsSkyglass(block.getWorld(), block.getType())) {
      placed.markPlaced(block);
    }
  }

  /** Mechanisms such as sign bridges put blocks back without a place event. */
  void onMechanism(AuditedBlockChanges.Change change) {
    var block = change.location().getBlock();
    if (holdsSkyglass(block.getWorld(), change.after().getMaterial())) {
      placed.markPlaced(block);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPistonExtend(BlockPistonExtendEvent event) {
    onMoved(event.getBlocks(), event.getDirection());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPistonRetract(BlockPistonRetractEvent event) {
    onMoved(event.getBlocks(), event.getDirection());
  }

  private void onMoved(List<Block> moved, BlockFace direction) {
    for (var block : moved) {
      if (holdsSkyglass(block.getWorld(), block.getType())) {
        placed.markMoved(block, direction);
      }
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onBreak(BlockBreakEvent event) {
    var block = event.getBlock();
    if (!holdsSkyglass(block.getWorld(), block.getType())) {
      return;
    }
    var wasPlaced = placed.isPlaced(block);
    placed.clear(block);
    var player = event.getPlayer();
    var tool = player.getInventory().getItemInMainHand();
    var broken =
        new GlassBreak(
            wasPlaced,
            player.getGameMode() != GameMode.CREATIVE
                && event.isDropItems()
                && Tag.ITEMS_PICKAXES.isTagged(tool.getType()),
            tool.containsEnchantment(Enchantment.SILK_TOUCH),
            tool.getEnchantmentLevel(Enchantment.FORTUNE));
    var amount = broken.skyglass(runtime.config().skylands().glass(), odds.random());
    if (amount > 0) {
      block
          .getWorld()
          .dropItemNaturally(
              block.getLocation().toCenterLocation(), items.create(GearKind.SKYGLASS, amount));
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onDeath(EntityDeathEvent event) {
    var mob = event.getEntity();
    var killer = mob.getKiller();
    if (!(mob instanceof Enemy)
        || !runtime.inSkylands(mob.getWorld())
        || killer == null
        || !Humans.isHuman(killer)
        || MADE.contains(mob.getEntitySpawnReason())) {
      return;
    }
    var level = odds.levels().levelOf(mob).orElse(0);
    if (odds.random().nextDouble() < runtime.config().skylands().mobs().chance(level)) {
      event.getDrops().add(items.create(GearKind.SKYGLASS, 1));
    }
  }
}
