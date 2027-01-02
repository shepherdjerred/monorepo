package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.destroystokyo.paper.event.player.PlayerElytraBoostEvent;
import com.shepherdjerred.thestorm.skygear.domain.Cooldowns;
import com.shepherdjerred.thestorm.skygear.domain.FlightLimits;
import org.bukkit.Material;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerItemDamageEvent;
import org.bukkit.inventory.meta.Damageable;

/** Makes elytra wear out faster and rockets carry less far, in Skylands only. */
final class FlightLimiter implements Listener {

  private final GearRuntime runtime;
  private final FlightLimits limits;
  private final Cooldowns boosts = new Cooldowns();

  FlightLimiter(GearRuntime runtime) {
    this.runtime = runtime;
    this.limits = runtime.config().skylands().flight();
  }

  /** The damage in this event already includes the Unbreaking roll. */
  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onWear(PlayerItemDamageEvent event) {
    var item = event.getItem();
    if (item.getType() != Material.ELYTRA
        || !runtime.inSkylands(event.getPlayer().getWorld())
        || !(item.getItemMeta() instanceof Damageable worn)) {
      return;
    }
    var most = worn.hasMaxDamage() ? worn.getMaxDamage() : item.getType().getMaxDurability();
    event.setDamage(limits.wear(event.getDamage(), most - worn.getDamage()));
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onBoost(PlayerElytraBoostEvent event) {
    var player = event.getPlayer();
    if (!runtime.inSkylands(player.getWorld())) {
      return;
    }
    var id = player.getUniqueId();
    var left = boosts.left(id, runtime.now());
    if (left.isPositive()) {
      event.setShouldConsume(false);
      event.setCancelled(true);
      player.setCooldown(Material.FIREWORK_ROCKET, GearRuntime.ticks(left));
      runtime.refuse(player, left);
      return;
    }
    var rocket = event.getFirework();
    rocket.setTicksToDetonate(limits.boost(rocket.getTicksToDetonate()));
    boosts.start(id, runtime.now().plus(limits.boostRest()));
    player.setCooldown(Material.FIREWORK_ROCKET, GearRuntime.ticks(limits.boostRest()));
  }
}
