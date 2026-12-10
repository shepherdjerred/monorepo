package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.InstantSource;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.entity.Creeper;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityTargetLivingEntityEvent;
import org.bukkit.event.entity.ExplosionPrimeEvent;

/**
 * Sanctuary's zones ({@link SpellState#sanctuaries()}): a player inside cannot hurt another player
 * and cannot be hurt by one, by hand, projectile or spell; hostile monsters cannot pick a target
 * inside and creepers inside cannot ignite. The ticker pushes monsters out. Like Ward, a monster on
 * land where the sanctuary's caster may not build is left alone, and the immune bosses ignore it.
 */
final class SanctuaryListener implements Listener {

  private final SpellState state;
  private final InstantSource time;
  private final Targets targets;
  private final Guard guard;

  SanctuaryListener(SpellState state, InstantSource time, Targets targets, Guard guard) {
    this.state = state;
    this.time = time;
    this.targets = targets;
    this.guard = guard;
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onFight(EntityDamageByEntityEvent event) {
    if (!(event.getEntity() instanceof Player victim)) {
      return;
    }
    attacker(event.getDamager())
        .filter(attacker -> !attacker.equals(victim))
        .filter(attacker -> sheltered(victim) || sheltered(attacker))
        .ifPresent(attacker -> event.setCancelled(true));
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onTarget(EntityTargetLivingEntityEvent event) {
    var target = event.getTarget();
    if (target != null
        && event.getEntity() instanceof Enemy
        && event.getEntity() instanceof LivingEntity mob
        && !targets.isImmune(mob)
        && guarded(target.getLocation(), mob)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onPrime(ExplosionPrimeEvent event) {
    if (event.getEntity() instanceof Creeper creeper
        && !targets.isImmune(creeper)
        && guarded(creeper.getLocation(), creeper)) {
      event.setCancelled(true);
    }
  }

  private static Optional<Player> attacker(Entity damager) {
    if (damager instanceof Player player) {
      return Optional.of(player);
    }
    if (damager instanceof Projectile projectile
        && projectile.getShooter() instanceof Player player) {
      return Optional.of(player);
    }
    return Optional.empty();
  }

  private boolean sheltered(Player player) {
    Entity body = player;
    var at = body.getLocation();
    return state
        .sanctuaries()
        .covering(at.getWorld().getKey().asString(), vec(at), time.instant())
        .isPresent();
  }

  /** True when a sanctuary covers {@code where} and its caster may affect {@code mob}. */
  private boolean guarded(Location where, LivingEntity mob) {
    var point = vec(where);
    return state.sanctuaries().active(time.instant()).stream()
        .filter(zone -> zone.contains(where.getWorld().getKey().asString(), point))
        .anyMatch(zone ->
            guard
                .harmDenial(
                    zone.owner(),
                    new Location(
                        where.getWorld(), zone.centre().x(), zone.centre().y(), zone.centre().z()),
                    mob)
                .isEmpty());
  }

  private static Vec3 vec(Location at) {
    return new Vec3(at.getX(), at.getY(), at.getZ());
  }
}
