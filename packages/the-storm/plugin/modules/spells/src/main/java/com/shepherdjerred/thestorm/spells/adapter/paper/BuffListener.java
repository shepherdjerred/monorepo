package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.geometry.Chain;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.util.IdentityHashMap;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.LivingEntity;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;

/**
 * Applies {@link SpellState#buffs()} to damage. At {@link EventPriority#HIGH} the buffs reshape the
 * hit (Hex's extra damage); at {@link EventPriority#MONITOR}, only if nothing cancelled it, their
 * reactions run (Thornskin's and Flame Wreath's reflected blows, Flame Wreath's burning hits).
 *
 * <p>Reactions land through {@link Harm} as their buff's caster, so the guard and PvP decide them
 * like any spell. Their damage is magic, never melee, and any hit raised while reactions run is
 * marked as a reaction, so a reflected blow never reflects again. Buffs do nothing in sealed
 * worlds.
 */
final class BuffListener implements Listener {

  private final Lasting.Parts parts;
  private final IdentityHashMap<EntityDamageEvent, Buffs.Resolution> pending =
      new IdentityHashMap<>();
  private int reacting;

  BuffListener(Lasting.Parts parts) {
    this.parts = parts;
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onDamage(EntityDamageEvent event) {
    if (parts.sealed().isSealed(event.getEntity().getWorld())) {
      return;
    }
    var hit =
        new Buffs.Hit(
            event.getEntity().getUniqueId(),
            attacker(event),
            event.getDamage(),
            melee(event),
            reacting > 0);
    var resolution = parts.state().buffs().resolve(hit, parts.time().instant());
    if (resolution.inert(event.getDamage())) {
      return;
    }
    if (Double.compare(resolution.damage(), event.getDamage()) != 0) {
      event.setDamage(resolution.damage());
    }
    pending.put(event, resolution);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onDamageSettled(EntityDamageEvent event) {
    var resolution = pending.remove(event);
    if (resolution == null || event.isCancelled()) {
      return;
    }
    parts.state().buffs().commit(resolution);
    reacting++;
    try {
      resolution.reactions().forEach(this::react);
    } finally {
      reacting--;
    }
  }

  private void react(Buffs.Reaction reaction) {
    switch (reaction) {
      case Buffs.Reaction.Retaliate(var caster, var target, var damage, var fireTicks) ->
          land(caster, target, Harm.Blow.none().withDamage(damage).withFire(fireTicks));
      case Buffs.Reaction.Ignite(var caster, var target, var fireTicks) ->
          land(caster, target, Harm.Blow.none().withFire(fireTicks));
      // Spells batch 4
      case Buffs.Reaction.Arc arc -> arc(arc);
      case Buffs.Reaction.Redirect(var caster, var target, var damage) ->
          land(caster, target, Harm.Blow.none().withDamage(damage));
    }
  }

  private void land(UUID casterId, UUID targetId, Harm.Blow blow) {
    var caster = parts.server().getPlayer(casterId);
    if (caster == null
        || !(parts.server().getEntity(targetId) instanceof LivingEntity target)
        || !parts.targets().affectable(caster, target)) {
      return;
    }
    parts.harm().strike(caster, target, blow);
  }

  // Spells batch 4

  /**
   * Overcharge's arc: from the victim of the caster's melee hit to the nearest hostile monsters the
   * caster may harm, each jump in sight and within reach.
   */
  private void arc(Buffs.Reaction.Arc arc) {
    var caster = parts.server().getPlayer(arc.caster());
    if (caster == null || !(parts.server().getEntity(arc.from()) instanceof LivingEntity from)) {
      return;
    }
    var start = from.getLocation();
    var nearby =
        parts.targets().around(caster, start, arc.jumpRange() * arc.arcs()).stream()
            .filter(Enemy.class::isInstance)
            .toList();
    var candidates =
        parts.guard().creatures(caster, nearby).allowed().stream()
            .map(creature -> new Chain.Link<>(creature, position(creature)))
            .toList();
    var path =
        Chain.path(
            new Chain.Link<>(from, position(from)),
            candidates,
            new Chain.Reach(arc.jumpRange(), arc.arcs() + 1),
            LivingEntity::hasLineOfSight);
    var previous = from;
    for (var target : path.subList(1, path.size())) {
      var blow = Harm.Blow.none().withDamage(arc.damage());
      if (!parts.harm().of(SpellKind.OVERCHARGE).strike(caster, target, blow)) {
        break;
      }
      parts.fx().line(SpellKind.OVERCHARGE, chest(previous), chest(target));
      previous = target;
    }
  }

  private static Vec3 position(LivingEntity creature) {
    var at = creature.getLocation();
    return new Vec3(at.getX(), at.getY(), at.getZ());
  }

  private static Location chest(LivingEntity creature) {
    return creature.getLocation().add(0, creature.getHeight() / 2, 0);
  }

  private static Optional<UUID> attacker(EntityDamageEvent event) {
    return event instanceof EntityDamageByEntityEvent byEntity
        ? Optional.of(byEntity.getDamager().getUniqueId())
        : Optional.empty();
  }

  /** A melee blow: struck in person by a creature, not shot, cast or thrown. */
  static boolean melee(EntityDamageEvent event) {
    var cause = event.getCause();
    return event instanceof EntityDamageByEntityEvent byEntity
        && (byEntity.getDamager() instanceof LivingEntity)
        && (cause == EntityDamageEvent.DamageCause.ENTITY_ATTACK
            || cause == EntityDamageEvent.DamageCause.ENTITY_SWEEP_ATTACK);
  }

  /** True while no hit is waiting for its outcome, for tests. */
  boolean settled() {
    return pending.isEmpty() && reacting == 0;
  }
}
