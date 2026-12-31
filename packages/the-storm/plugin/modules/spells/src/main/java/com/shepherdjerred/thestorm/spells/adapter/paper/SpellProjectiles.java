package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.projectile.Flights;
import java.time.Duration;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Server;
import org.bukkit.entity.Explosive;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.ThrowableProjectile;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.event.world.EntitiesUnloadEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.util.Vector;

/**
 * Spell projectiles: real projectiles (so players see them fly and dodge them) whose vanilla hit
 * never happens. When one hits, its spell's {@link Harm.Blow} lands through {@link Harm#strike}, so
 * the hit is attributed to the caster and checked against land protection and PvP at the moment it
 * lands; a protected creature is untouched. A spell projectile never changes or ignites a block,
 * drops nothing, cannot be knocked back by its target, is not saved with its chunk (it vanishes on
 * chunk unload and restart) and vanishes after its lifetime. Only the caster recorded at launch can
 * be credited, however the projectile is redirected. Main thread only.
 */
public final class SpellProjectiles implements Listener {

  private final Flights flights = new Flights();
  private final Map<UUID, Shot> shots = new HashMap<>();
  private final Map<UUID, Projectile> inAir = new HashMap<>();
  private final Harm harm;
  private final Targets targets;
  private final Fx fx;
  private final Server server;
  private final InstantSource time;

  /** What a spell projectile does to the creature it hits; landed through {@link Harm#strike}. */
  @FunctionalInterface
  public interface Payload {

    /**
     * The blow for {@code target}, hit by a projectile moving along {@code heading} (a unit vector,
     * for knockback).
     */
    Harm.Blow blow(LivingEntity target, Vector heading);
  }

  /** Something a projectile does along its way, every sweep while it flies. */
  @FunctionalInterface
  public interface Wake {

    /** The projectile cast by {@code caster} is at {@code where}. */
    void at(Player caster, Location where);

    /** A projectile that does nothing on its way. */
    static Wake none() {
      return (caster, where) -> {};
    }
  }

  /**
   * One spell projectile.
   *
   * @param kind which spell (its particles mark the hit)
   * @param type the projectile entity to launch
   * @param look the item a thrown projectile shows, if not its own
   * @param speed blocks per tick
   * @param lifetime how long it may fly before vanishing
   * @param payload what it does to the creature it hits
   * @param wake what it does along its way
   */
  public record Shot(
      SpellKind kind,
      Class<? extends Projectile> type,
      Optional<Material> look,
      double speed,
      Duration lifetime,
      Payload payload,
      Wake wake) {}

  public SpellProjectiles(Harm harm, Targets targets, Fx fx, ServerClock clock) {
    this.harm = harm;
    this.targets = targets;
    this.fx = fx;
    this.server = clock.server();
    this.time = clock.time();
  }

  /** Launches {@code shot} from {@code caster}'s eyes the way they look. */
  public Projectile launch(Player caster, Shot shot) {
    var heading = caster.getEyeLocation().getDirection().normalize().multiply(shot.speed());
    var projectile =
        caster.launchProjectile(
            shot.type(),
            heading,
            launched -> {
              launched.setShooter(caster);
              launched.setPersistent(false);
              if (launched instanceof Explosive explosive) {
                explosive.setIsIncendiary(false);
                explosive.setYield(0);
              }
              if (launched instanceof ThrowableProjectile thrown) {
                shot.look().ifPresent(material -> thrown.setItem(ItemStack.of(material)));
              }
            });
    var id = projectile.getUniqueId();
    flights.launch(
        new Flights.Flight(
            id, caster.getUniqueId(), shot.kind(), time.instant().plus(shot.lifetime())));
    shots.put(id, shot);
    inAir.put(id, projectile);
    return projectile;
  }

  /** True while {@code projectile} is a spell projectile in the air. */
  public boolean flying(Projectile projectile) {
    return flights.of(projectile.getUniqueId()).isPresent();
  }

  /** Removes projectiles out of time and runs the others' wakes. */
  void tick() {
    for (var flight : flights.expire(time.instant())) {
      forget(flight.projectile()).ifPresent(Projectile::remove);
    }
    for (var flight : flights.all()) {
      var projectile = inAir.get(flight.projectile());
      var shot = shots.get(flight.projectile());
      var caster = server.getPlayer(flight.caster());
      if (projectile == null || shot == null || caster == null || !projectile.isValid()) {
        flights.land(flight.projectile());
        forget(flight.projectile()).ifPresent(Projectile::remove);
        continue;
      }
      shot.wake().at(caster, projectile.getLocation());
    }
  }

  /** Removes every spell projectile, at shutdown. */
  void clear() {
    for (var flight : flights.clear()) {
      forget(flight.projectile()).ifPresent(Projectile::remove);
    }
  }

  private Optional<Projectile> forget(UUID id) {
    shots.remove(id);
    return Optional.ofNullable(inAir.remove(id));
  }

  /**
   * Replaces a spell projectile's vanilla hit (damage, knockback, ignition, block changes) with its
   * spell's blow, landed only on a creature the caster may still affect.
   */
  @EventHandler(priority = EventPriority.LOWEST)
  void onHit(ProjectileHitEvent event) {
    var projectile = event.getEntity();
    var flight = flights.land(projectile.getUniqueId());
    if (flight.isEmpty()) {
      return;
    }
    event.setCancelled(true);
    var heading = projectile.getVelocity();
    var shot = Optional.ofNullable(shots.get(projectile.getUniqueId()));
    forget(projectile.getUniqueId());
    projectile.remove();
    var caster = server.getPlayer(flight.get().caster());
    if (caster == null
        || shot.isEmpty()
        || !(event.getHitEntity() instanceof LivingEntity target)
        || !targets.affectable(caster, target)) {
      return;
    }
    var unit = heading.lengthSquared() == 0 ? new Vector() : heading.clone().normalize();
    var blow = shot.get().payload().blow(target, unit);
    if (harm.of(flight.get().kind()).strike(caster, target, blow)) {
      fx.burst(
          flight.get().kind(), target.getLocation().add(0, target.getHeight() / 2, 0), 12, 0.3);
    }
  }

  /** Nothing can bat a spell projectile back (a punched fireball would change owner). */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onDamage(EntityDamageEvent event) {
    if (event.getEntity() instanceof Projectile projectile && flying(projectile)) {
      event.setCancelled(true);
    }
  }

  /** A projectile whose chunk unloads is gone: it is not saved, so it is forgotten too. */
  @EventHandler
  void onUnload(EntitiesUnloadEvent event) {
    for (var entity : event.getEntities()) {
      if (entity instanceof Projectile projectile
          && flights.land(entity.getUniqueId()).isPresent()) {
        forget(entity.getUniqueId());
        projectile.remove();
      }
    }
  }
}
