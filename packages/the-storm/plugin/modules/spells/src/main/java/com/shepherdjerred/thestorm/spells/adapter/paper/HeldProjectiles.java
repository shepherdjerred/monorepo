package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import com.shepherdjerred.thestorm.spells.domain.projectile.Suspensions;
import java.time.Duration;
import java.util.Optional;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Fireball;
import org.bukkit.entity.FishHook;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.world.EntitiesLoadEvent;
import org.bukkit.event.world.EntitiesUnloadEvent;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.util.Vector;

/**
 * Holds vanilla projectiles still in the air for a while (Time Stop), then lets each fly on exactly
 * as it was: same velocity, gravity and (for fireballs) acceleration. A held projectile is never
 * removed, copied or redirected; only its motion pauses. It is let go when its time runs out, when
 * its chunk unloads (so it is saved flying), when its caster leaves, and at shutdown; it carries
 * its flight as a marker, so one a crash saved mid-hold flies on when it loads.
 *
 * <p>Spell projectiles (never saved, see {@link SpellProjectiles}), fishing hooks and arrows
 * already stuck in a block are never held. Holding acts as the caster: a projectile someone shot is
 * held only if the caster's spell may affect its shooter (so PvP and claims hold), and one without
 * a shooter only where the caster may build. The caster's own shots fly on. Main thread only.
 */
public final class HeldProjectiles implements Listener {

  private static final NamespacedKey FLIGHT = new NamespacedKey("thestorm", "spell_held_flight");

  private final Suspensions suspensions = new Suspensions();
  private final Lasting.Parts parts;

  HeldProjectiles(Lasting.Parts parts) {
    this.parts = parts;
  }

  /**
   * Holds {@code projectile} still for {@code lasts} on {@code caster}'s behalf. Returns false
   * (changing nothing) when it may not be held.
   */
  public boolean hold(Player caster, Projectile projectile, Duration lasts) {
    if (!canHold(caster, projectile)) {
      return false;
    }
    var flight =
        new Suspensions.Flight(
            vec(projectile.getVelocity()),
            projectile.hasGravity(),
            projectile instanceof Fireball fireball ? vec(fireball.getAcceleration()) : Vec3.ZERO);
    var held =
        suspensions.hold(
            new Suspensions.Hold(
                projectile.getUniqueId(),
                caster.getUniqueId(),
                flight,
                parts.time().instant().plus(lasts)));
    if (!held) {
      return false;
    }
    projectile.getPersistentDataContainer().set(FLIGHT, PersistentDataType.STRING, flight.encode());
    projectile.setGravity(false);
    still(projectile);
    return true;
  }

  /** True while {@code projectile} is held. */
  public boolean holds(Entity projectile) {
    return suspensions.holds(projectile.getUniqueId());
  }

  /** Whether a projectile can be suspended as part of this cast. */
  public boolean canHold(Player caster, Projectile projectile) {
    if (!projectile.isValid()
        || !projectile.isPersistent()
        || projectile instanceof FishHook
        || (projectile instanceof AbstractArrow arrow && arrow.isInBlock())
        || suspensions.holds(projectile.getUniqueId())) {
      return false;
    }
    if (projectile.getShooter() instanceof LivingEntity shooter) {
      return !shooter.equals(caster) && parts.guard().harmDenial(caster, shooter).isEmpty();
    }
    return parts.guard().denial(caster, ProtectedAction.BUILD, projectile.getLocation()).isEmpty();
  }

  /** Lets go every projectile whose time is up, and keeps the rest still. */
  void tick() {
    for (var hold : suspensions.expire(parts.time().instant())) {
      release(hold);
    }
    for (var hold : suspensions.all()) {
      projectile(hold).ifPresent(HeldProjectiles::still);
    }
  }

  /** Lets go every projectile, at shutdown. */
  void endAll() {
    suspensions.releaseAll().forEach(this::release);
  }

  private void release(Suspensions.Hold hold) {
    projectile(hold).ifPresent(projectile -> fly(projectile, hold.flight()));
  }

  private Optional<Projectile> projectile(Suspensions.Hold hold) {
    return parts.server().getEntity(hold.projectile()) instanceof Projectile projectile
            && projectile.isValid()
        ? Optional.of(projectile)
        : Optional.empty();
  }

  private static void still(Projectile projectile) {
    projectile.setVelocity(new Vector());
    if (projectile instanceof Fireball fireball) {
      fireball.setAcceleration(new Vector());
    }
  }

  /** Sends {@code projectile} on as {@code flight} describes and drops its marker. */
  private static void fly(Projectile projectile, Suspensions.Flight flight) {
    projectile.getPersistentDataContainer().remove(FLIGHT);
    projectile.setGravity(flight.gravity());
    projectile.setVelocity(vector(flight.velocity()));
    if (projectile instanceof Fireball fireball) {
      fireball.setAcceleration(vector(flight.acceleration()));
    }
  }

  /** A held projectile is saved flying. */
  @EventHandler
  void onUnload(EntitiesUnloadEvent event) {
    if (suspensions.isEmpty()) {
      return;
    }
    for (var entity : event.getEntities()) {
      if (entity instanceof Projectile projectile) {
        suspensions
            .release(projectile.getUniqueId())
            .ifPresent(hold -> fly(projectile, hold.flight()));
      }
    }
  }

  /** Sends on projectiles a crash saved while held. */
  @EventHandler
  void onLoad(EntitiesLoadEvent event) {
    for (var entity : event.getEntities()) {
      if (!(entity instanceof Projectile projectile) || suspensions.holds(entity.getUniqueId())) {
        continue;
      }
      var marker = projectile.getPersistentDataContainer().get(FLIGHT, PersistentDataType.STRING);
      if (marker != null) {
        fly(
            projectile,
            Suspensions.Flight.decode(marker)
                .orElseThrow(() ->
                    new IllegalStateException("unreadable held-projectile marker " + marker)));
      }
    }
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    suspensions.releaseCaster(event.getPlayer().getUniqueId()).forEach(this::release);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onDeath(PlayerDeathEvent event) {
    suspensions.releaseCaster(event.getEntity().getUniqueId()).forEach(this::release);
  }

  private static Vec3 vec(Vector vector) {
    return new Vec3(vector.getX(), vector.getY(), vector.getZ());
  }

  private static Vector vector(Vec3 vec) {
    return new Vector(vec.x(), vec.y(), vec.z());
  }
}
