package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityShootBowEvent;
import org.bukkit.event.entity.ProjectileLaunchEvent;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;

/**
 * Applies the buffs that stop, survive or answer damage: at {@link EventPriority#LOWEST} an immune
 * holder's hit (Aegis, a frozen player) and a harmless holder's blow (a frozen player) are
 * cancelled; at {@link EventPriority#HIGHEST}, after every other change to the hit, a lethal hit on
 * a last stand's holder (Phoenix) is cancelled and the holder is left burning at the stand's
 * health; at {@link EventPriority#MONITOR}, only for hits that landed, the damage adds to any
 * accrual on the victim (Death Mark) and a smiting holder's melee blow calls lightning (Stormlord).
 *
 * <p>The void, {@code /kill} and the world border go through every hook ({@link Unblockable}).
 * Lightning lands through {@link Harm} as magic damage from the buff's caster, so the guard and PvP
 * decide it, and it is never a melee blow: a smite never smites again, and while one lands no hit
 * smites. Buffs do nothing in sealed worlds.
 */
final class BuffHooksListener implements Listener {

  private final Lasting.Parts parts;
  private int smiting;

  BuffHooksListener(Lasting.Parts parts) {
    this.parts = parts;
  }

  private Buffs buffs() {
    return parts.state().buffs();
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onShielded(EntityDamageEvent event) {
    if (ignored(event)) {
      return;
    }
    var now = parts.time().instant();
    var immune = buffs().immune(event.getEntity().getUniqueId(), now);
    var harmless =
        event instanceof EntityDamageByEntityEvent byEntity
            && buffs().harmless(byEntity.getDamager().getUniqueId(), now);
    if (immune || harmless) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onShoot(EntityShootBowEvent event) {
    if (cannotAttack(event.getEntity())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onLaunch(ProjectileLaunchEvent event) {
    if (event.getEntity().getShooter() instanceof Entity shooter && cannotAttack(shooter)) {
      event.setCancelled(true);
    }
  }

  private boolean cannotAttack(Entity shooter) {
    return !parts.sealed().isSealed(shooter.getWorld())
        && buffs().harmless(shooter.getUniqueId(), parts.time().instant());
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onLethal(EntityDamageEvent event) {
    if (ignored(event) || !(event.getEntity() instanceof LivingEntity victim)) {
      return;
    }
    // Paper has already deducted absorption from the final damage.
    var health = victim.getHealth();
    buffs()
        .lastStand(victim.getUniqueId(), event.getFinalDamage(), health, parts.time().instant())
        .ifPresent(rescue -> {
          event.setCancelled(true);
          buffs().spend(rescue.buff());
          rise(victim, rescue);
        });
  }

  /** Leaves {@code victim} at the stand's health, burning, with fire resistance. */
  private void rise(LivingEntity victim, Buffs.Rescue rescue) {
    var stand = rescue.stand();
    var maxHealth = victim.getAttribute(Attribute.MAX_HEALTH);
    var ceiling = maxHealth == null ? stand.health() : maxHealth.getValue();
    victim.setHealth(Math.min(ceiling, stand.health()));
    victim.setFireTicks(Math.max(victim.getFireTicks(), stand.fireTicks()));
    victim.addPotionEffect(
        new PotionEffect(
            PotionEffectType.FIRE_RESISTANCE, stand.fireResistanceTicks(), 0, false, true, true));
    SpellKind.byId(rescue.buff().spell())
        .ifPresent(kind -> {
          var chest = victim.getLocation().add(0, victim.getHeight() / 2, 0);
          parts.fx().burst(kind, chest, 80, 0.8);
          parts.fx().ring(kind, victim.getLocation(), 2);
          parts.fx().sound(kind, chest);
        });
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onLanded(EntityDamageEvent event) {
    if (ignored(event) || !(event.getEntity() instanceof LivingEntity victim)) {
      return;
    }
    var now = parts.time().instant();
    var taken = Math.min(event.getFinalDamage(), victim.getHealth() + victim.getAbsorptionAmount());
    buffs().accrue(victim.getUniqueId(), taken, now);
    if (smiting > 0 || !BuffListener.melee(event)) {
      return;
    }
    var attacker = ((EntityDamageByEntityEvent) event).getDamager().getUniqueId();
    var bolts = buffs().smites(attacker, now);
    if (bolts.isEmpty()) {
      return;
    }
    smiting++;
    try {
      bolts.forEach(bolt -> smite(bolt, victim));
    } finally {
      smiting--;
    }
  }

  private void smite(Buffs.Bolt bolt, LivingEntity victim) {
    var caster = parts.server().getPlayer(bolt.caster());
    if (caster == null || !victim.isValid() || !parts.targets().affectable(caster, victim)) {
      return;
    }
    var blow = Harm.Blow.none().withDamage(bolt.damage());
    if (parts.harm().of(bolt.spell()).strike(caster, victim, blow)) {
      victim.getWorld().strikeLightningEffect(victim.getLocation());
      SpellKind.byId(bolt.spell())
          .ifPresent(kind -> parts.fx().burst(kind, victim.getLocation(), 20, 0.5));
    }
  }

  /** Hits no buff may touch: in a sealed world, or from the void, /kill or the world border. */
  private boolean ignored(EntityDamageEvent event) {
    return Unblockable.bypasses(event.getCause())
        || parts.sealed().isSealed(event.getEntity().getWorld());
  }

  /** True while no lightning is landing, for tests. */
  boolean settled() {
    return smiting == 0;
  }
}
