package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.item.CustomItems;
import com.shepherdjerred.thestorm.seasonal.domain.Signal;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Statistic;
import org.bukkit.block.data.Ageable;
import org.bukkit.entity.Item;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.player.PlayerFishEvent;
import org.bukkit.event.player.PlayerStatisticIncrementEvent;

/**
 * Turns gameplay into {@link Signal}s for running goals and contests. A counted block broken again
 * this session takes its placement back from whoever placed it, so placing and breaking the same
 * lantern does not farm a goal.
 */
final class MetricSignals implements Listener {

  private static final double SNOW_BELOW = 0.15;

  private final SeasonalRuntime runtime;
  private final Contributions contributions;
  private final OrdinaryKills kills;
  private final Map<Location, UUID> placed = new HashMap<>();

  MetricSignals(SeasonalRuntime runtime, Contributions contributions, OrdinaryKills kills) {
    this.runtime = runtime;
    this.contributions = contributions;
    this.kills = kills;
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onPlace(BlockPlaceEvent event) {
    var signal = new Signal.BlockPlaced(event.getBlockPlaced().getType().name());
    if (!runtime.live().live()
        || !runtime.eligible(event.getPlayer())
        || CustomItems.isCustom(event.getItemInHand())
        || !contributions.counts(signal)) {
      return;
    }
    var player = event.getPlayer().getUniqueId();
    placed.put(event.getBlockPlaced().getLocation(), player);
    contributions.record(player, signal);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onBreak(BlockBreakEvent event) {
    if (!runtime.live().live()) {
      return;
    }
    var block = event.getBlock();
    var material = block.getType().name();
    var placer = placed.remove(block.getLocation());
    if (placer != null) {
      contributions.record(placer, new Signal.BlockUnplaced(material));
    }
    if (runtime.eligible(event.getPlayer())
        && block.getBlockData() instanceof Ageable crop
        && crop.getAge() == crop.getMaximumAge()) {
      contributions.record(event.getPlayer().getUniqueId(), new Signal.CropHarvested(material));
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onFish(PlayerFishEvent event) {
    if (!runtime.live().live()
        || !runtime.eligible(event.getPlayer())
        || event.getState() != PlayerFishEvent.State.CAUGHT_FISH
        || !(event.getCaught() instanceof Item caught)
        || CustomItems.isCustom(caught.getItemStack())) {
      return;
    }
    var coldWater = event.getHook().getLocation().getBlock().getTemperature() < SNOW_BELOW;
    contributions.record(
        event.getPlayer().getUniqueId(),
        new Signal.FishCaught(caught.getItemStack().getType().name(), coldWater));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onCraft(PlayerStatisticIncrementEvent event) {
    var material = event.getMaterial();
    if (!runtime.live().live()
        || !runtime.eligible(event.getPlayer())
        || event.getStatistic() != Statistic.CRAFT_ITEM
        || material == null) {
      return;
    }
    var amount = event.getNewValue() - event.getPreviousValue();
    if (amount > 0) {
      contributions.record(
          event.getPlayer().getUniqueId(), new Signal.ItemCrafted(material.name(), amount));
    }
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onKill(EntityDeathEvent event) {
    if (!runtime.live().live()) {
      return;
    }
    var victim = event.getEntity();
    kills
        .killer(victim)
        .ifPresent(killer ->
            contributions.record(
                killer.getUniqueId(), new Signal.MobKilled(victim.getType().name())));
  }

  /** Forgets placements; they only guard against undo within one session. */
  void clear() {
    placed.clear();
  }
}
