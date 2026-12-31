package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import java.util.List;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.EnderDragon;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.persistence.PersistentDataType;

/**
 * Counts the blocks players place and break and the Ender Dragon fights they start and win, without
 * recording who or where. Changes the server or a plugin makes (WorldEdit, arena resets) fire no
 * player block event, so they are never counted. Main thread only.
 */
public final class BlockAndDragonCounts implements Listener {

  private static final String PLACED = "placed";
  private static final String BROKEN = "broken";
  private static final String STARTED = "started";
  private static final String WON = "won";

  /** Saved with the dragon, so a restart during a fight does not count its start again. */
  static final NamespacedKey FOUGHT = new NamespacedKey("thestorm", "dragon_fought");

  private final GameCounters counters;

  public BlockAndDragonCounts(GameCounters counters) {
    this.counters = counters;
    counters.declare(GameCounter.BLOCKS, List.of(PLACED, BROKEN));
    counters.declare(GameCounter.DRAGON_FIGHTS, List.of(STARTED, WON));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPlace(BlockPlaceEvent event) {
    block(event.getPlayer(), PLACED);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onBreak(BlockBreakEvent event) {
    block(event.getPlayer(), BROKEN);
  }

  /** A fight starts with the first blow a player lands on a dragon. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDamage(EntityDamageByEntityEvent event) {
    if (!(event.getEntity() instanceof EnderDragon dragon)
        || !(event.getDamageSource().getCausingEntity() instanceof Player player)
        || !GameCounters.countable(player)) {
      return;
    }
    var data = dragon.getPersistentDataContainer();
    if (!data.has(FOUGHT, PersistentDataType.BYTE)) {
      data.set(FOUGHT, PersistentDataType.BYTE, (byte) 1);
      counters.add(GameCounter.DRAGON_FIGHTS, STARTED, dragon.getWorld());
    }
  }

  /** Only a fought dragon can be won, so wins never outnumber starts. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDeath(EntityDeathEvent event) {
    if (event.getEntity() instanceof EnderDragon dragon
        && dragon.getPersistentDataContainer().has(FOUGHT, PersistentDataType.BYTE)) {
      counters.add(GameCounter.DRAGON_FIGHTS, WON, dragon.getWorld());
    }
  }

  private void block(Player player, String subkey) {
    if (GameCounters.countable(player)) {
      counters.add(GameCounter.BLOCKS, subkey, player.getWorld());
    }
  }
}
