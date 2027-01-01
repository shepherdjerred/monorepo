package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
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
 * and cannot be hurt by one, by hand, projectile, spell or summon. Hostile monsters cannot pick a
 * target inside and creepers inside cannot ignite. The ticker pushes monsters out. Like Ward, a
 * monster on land where the sanctuary's caster may not build is left alone, and the immune bosses
 * ignore it.
 */
final class SanctuaryListener implements Listener {

  private final Lasting.Parts parts;
  private final Summons summons;

  SanctuaryListener(Lasting.Parts parts, Summons summons) {
    this.parts = parts;
    this.summons = summons;
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onFight(EntityDamageByEntityEvent event) {
    if (!(event.getEntity() instanceof Player victim)
        || parts.guard().duels().participating(victim.getUniqueId())) {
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
        && !parts.targets().isImmune(mob)
        && guarded(target.getLocation(), mob)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onPrime(ExplosionPrimeEvent event) {
    if (event.getEntity() instanceof Creeper creeper
        && !parts.targets().isImmune(creeper)
        && guarded(creeper.getLocation(), creeper)) {
      event.setCancelled(true);
    }
  }

  private Optional<Player> attacker(Entity damager) {
    var source =
        damager instanceof Projectile projectile
                && projectile.getShooter() instanceof Entity shooter
            ? shooter
            : damager;
    return source instanceof Player player ? Optional.of(player) : summons.casterOf(source);
  }

  private boolean sheltered(Player player) {
    Entity body = player;
    var at = body.getLocation();
    return parts
        .state()
        .sanctuaries()
        .covering(at.getWorld().getKey().asString(), vec(at), parts.time().instant())
        .isPresent();
  }

  /** True when a sanctuary covers {@code where} and its caster may affect {@code mob}. */
  private boolean guarded(Location where, LivingEntity mob) {
    var point = vec(where);
    return parts.state().sanctuaries().active(parts.time().instant()).stream()
        .filter(zone -> zone.contains(where.getWorld().getKey().asString(), point))
        .anyMatch(zone ->
            parts
                .guard()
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
