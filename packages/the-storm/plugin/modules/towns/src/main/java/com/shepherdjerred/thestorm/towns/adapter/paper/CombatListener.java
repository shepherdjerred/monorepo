package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.app.PvpService;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.world.WorldEffect;
import io.papermc.paper.event.entity.EntityKnockbackEvent;
import io.papermc.paper.event.entity.EntityPushedByEntityAttackEvent;
import io.papermc.paper.event.player.PrePlayerAttackEntityEvent;
import java.util.Optional;
import java.util.stream.Stream;
import org.bukkit.damage.DamageSource;
import org.bukkit.entity.AreaEffectCloud;
import org.bukkit.entity.ArmorStand;
import org.bukkit.entity.Entity;
import org.bukkit.entity.FallingBlock;
import org.bukkit.entity.Hanging;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.AreaEffectCloudApplyEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.LingeringPotionSplashEvent;
import org.bukkit.event.entity.PotionSplashEvent;
import org.bukkit.event.weather.LightningStrikeEvent;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.jspecify.annotations.Nullable;

/**
 * Hurting things: PvP, pets, protected animals and decorations, whether by hand, projectile, primed
 * TNT, splash or lingering potion, knockback, or channeling lightning; and explosions and dispenser
 * projectiles hurting protected entities.
 */
final class CombatListener implements Listener {

  private final Guard guard;
  private final PvpService pvp;

  CombatListener(Guard guard, PvpService pvp) {
    this.guard = guard;
    this.pvp = pvp;
  }

  /**
   * A swing at something the player may not hurt is stopped before it lands, so it has no side
   * effects either: no sweep, no cooldown reset, no angering the victim.
   */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onSwing(PrePlayerAttackEntityEvent event) {
    // Scripted Citizens NPCs use the Player entity type, but town PvP flags do not apply to them.
    if (isStormScriptedNpc(event.getAttacked()) || isArenaEntity(event.getAttacked())) return;
    if (!guard.permitsHarm(event.getPlayer(), event.getAttacked(), true)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onDamage(EntityDamageEvent event) {
    var victim = event.getEntity();
    var source = event.getDamageSource();
    if (scriptedDamage(event) || isArenaEntity(victim)) {
      return;
    }
    var culprit = attacker(event);
    if (victim instanceof Player player && guard.land(victim).preventsPlayerDamage()) {
      event.setCancelled(!allowedArenaDamage(event, player, culprit));
      return;
    }
    if (unownedPreservedDamage(event)) {
      event.setCancelled(true);
      return;
    }
    if (culprit.isPresent()) {
      if (!guard.permitsHarm(culprit.get(), victim, true)) {
        event.setCancelled(true);
      }
      return;
    }
    var effect = worldEffect(source);
    if (effect == null) {
      return;
    }
    var origin = guard.land(Origins.of(source, victim));
    var land = guard.land(victim);
    var allowed =
        victim instanceof Player
            ? guard.allowsUntracedHarm(origin, land)
            : EntityKinds.subject(victim).isEmpty() || Guard.flows(effect, origin, land);
    if (!allowed) {
      event.setCancelled(true);
    }
  }

  private boolean allowedArenaDamage(
      EntityDamageEvent event, Player player, Optional<Culprit> culprit) {
    return culprit
        .filter(found -> guard.arenaFight(found, player) || permitsSelfEffect(event, player, found))
        .isPresent();
  }

  private boolean permitsSelfEffect(EntityDamageEvent event, Player player, Culprit culprit) {
    var source = event.getDamageSource().getDirectEntity();
    return (source instanceof org.bukkit.entity.WindCharge
            || source instanceof org.bukkit.entity.ThrownPotion
            || source instanceof AreaEffectCloud)
        && culprit.id().equals(player.getUniqueId())
        && guard.arenaMovement(player, culprit.from());
  }

  /** Temporary game mobs remain governed by the arena's fighter and combat listeners. */
  private boolean isArenaEntity(Entity entity) {
    return isArenaEntity(entity, guard.land(entity));
  }

  static boolean isArenaEntity(Entity entity, Land land) {
    return !(entity instanceof Player)
        && land instanceof Land.HeritageLand(var site, _, _)
        && site.profile() == com.shepherdjerred.thestorm.towns.domain.region.RegionProfile.ARENA
        && site.id()
            .equals(
                entity
                    .getPersistentDataContainer()
                    .get(
                        new org.bukkit.NamespacedKey("thestorm", "arena_entity"),
                        org.bukkit.persistence.PersistentDataType.STRING));
  }

  private static boolean scriptedDamage(EntityDamageEvent event) {
    return isStormScriptedNpc(event.getEntity())
        || isStormScriptedNpc(event.getDamageSource().getCausingEntity())
        || (event instanceof EntityDamageByEntityEvent byEntity
            && isStormScriptedNpc(byEntity.getDamager()));
  }

  private boolean unownedPreservedDamage(EntityDamageEvent event) {
    var victim = event.getEntity();
    return !(victim instanceof Player)
        && EntityKinds.subject(victim).isPresent()
        && isPreserved(victim)
        && guard.culprit(event.getDamageSource()).isEmpty()
        && !(event instanceof EntityDamageByEntityEvent byEntity
            && guard.culprit(byEntity.getDamager()).isPresent());
  }

  /**
   * A heritage site keeps all its creatures and fittings. In a place only the pictures, frames and
   * stands stay put when a mob's stray arrow hits them.
   */
  private boolean isPreserved(Entity victim) {
    var land = guard.land(victim);
    return land instanceof Land.HeritageLand
        || (land.isPlace() && (victim instanceof Hanging || victim instanceof ArmorStand));
  }

  /** Scripted story NPCs carry this tag; players never do. */
  static boolean isStormScriptedNpc(@Nullable Entity entity) {
    return entity != null && entity.getScoreboardTags().contains("storm_scripted_npc");
  }

  /** Only damage that survived protection and other plugins starts a combat switch lock. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPlayerDamage(EntityDamageEvent event) {
    if (!(event.getEntity() instanceof Player victim)
        || isStormScriptedNpc(victim)
        || event.getFinalDamage() <= 0
        || guard.isSealed(victim.getWorld())) {
      return;
    }
    attacker(event)
        .ifPresent(found -> {
          if (!found.id().equals(victim.getUniqueId()) && !guard.arenaFight(found, victim)) {
            pvp.recordFight(found.id(), victim.getUniqueId());
          }
        });
  }

  /** Some events identify the player through the damager alone. */
  private Optional<Culprit> attacker(EntityDamageEvent event) {
    return guard
        .culprit(event.getDamageSource())
        .or(() ->
            event instanceof EntityDamageByEntityEvent hit
                ? guard.culprit(hit.getDamager())
                : Optional.empty());
  }

  /**
   * The world effect behind damage nobody can be blamed for, or null for ordinary damage (mobs,
   * falls, fire): explosions, falling blocks, potion clouds and projectiles nobody shot, such as a
   * dispenser's.
   */
  private static @Nullable WorldEffect worldEffect(DamageSource source) {
    if (Culprits.isExplosion(source)) {
      return WorldEffect.EXPLOSION;
    }
    return switch (source.getDirectEntity()) {
      case FallingBlock _ -> WorldEffect.FALLING_BLOCK;
      case AreaEffectCloud _ -> WorldEffect.PROJECTILE_IMPACT;
      case Projectile projectile when !(projectile.getShooter() instanceof Entity) ->
          WorldEffect.PROJECTILE_IMPACT;
      case null, default -> null;
    };
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onSplash(PotionSplashEvent event) {
    var potion = event.getPotion();
    if (!harmful(potion.getEffects().stream())) {
      return;
    }
    var thrower = guard.culprit(potion);
    var origin = guard.land(guard.origin(potion));
    for (var victim : event.getAffectedEntities()) {
      if (!mayHarm(thrower, origin, victim)) {
        event.setIntensity(victim, 0);
      }
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onCloud(AreaEffectCloudApplyEvent event) {
    var cloud = event.getEntity();
    var thrower = guard.culprit(cloud);
    var origin = guard.land(guard.origin(cloud));
    if (thrower.isEmpty()
        && !Guard.flows(WorldEffect.PROJECTILE_IMPACT, origin, guard.land(cloud))) {
      event.setCancelled(true);
      return;
    }
    var base = cloud.getBasePotionType();
    var effects =
        Stream.concat(
            cloud.getCustomEffects().stream(),
            base == null ? Stream.empty() : base.getPotionEffects().stream());
    if (!harmful(effects)) {
      return;
    }
    event.getAffectedEntities().removeIf(victim -> !mayHarm(thrower, origin, victim));
  }

  /**
   * A lingering cloud remembers who threw its potion and where from, so it answers for them after
   * the thrower logs out or the dispenser is broken; a cloud nobody threw may not land on other
   * owners' land at all.
   */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onLingering(LingeringPotionSplashEvent event) {
    var potion = event.getEntity();
    var cloud = event.getAreaEffectCloud();
    var thrower = guard.culprit(potion);
    var origin = Origins.of(potion);
    if (thrower.isEmpty()
        && !Guard.flows(WorldEffect.PROJECTILE_IMPACT, guard.land(origin), guard.land(cloud))) {
      event.setCancelled(true);
      return;
    }
    guard.culprits().rememberCloud(cloud, thrower, origin);
  }

  /** A potion from a player follows their harm rules; one from a dispenser, the border rules. */
  private boolean mayHarm(Optional<Culprit> thrower, Land origin, Entity victim) {
    if (victim instanceof Player player && guard.land(victim).preventsPlayerDamage()) {
      return thrower
          .filter(found ->
              guard.arenaFight(found, player)
                  || (found.id().equals(player.getUniqueId())
                      && guard.arenaMovement(player, found.from())))
          .isPresent();
    }
    if (thrower.isPresent()) {
      return guard.permitsHarm(thrower.get(), victim, true);
    }
    var land = guard.land(victim);
    if (victim instanceof Player) {
      return guard.allowsUntracedHarm(origin, land);
    }
    return EntityKinds.subject(victim).isEmpty()
        || Guard.flows(WorldEffect.PROJECTILE_IMPACT, origin, land);
  }

  /**
   * Knockback from hits, wind charges, maces and spears follows the damage rules, silently. An
   * explosion's push nobody can be blamed for moves protected entities only where explosions are
   * allowed.
   */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onKnockback(EntityKnockbackEvent event) {
    var victim = event.getEntity();
    if (victim instanceof Player player && guard.land(victim).preventsPlayerDamage()) {
      // Paper attributes player-fired explosions to the shooter. Arena checks ownership,
      // range and the life of the wind charge before allowing this movement.
      if (event.getCause() == EntityKnockbackEvent.Cause.EXPLOSION
          && event instanceof EntityPushedByEntityAttackEvent push
          && player.equals(push.getPushedBy())
          && guard.arenaMovement(player, victim.getLocation())) return;
      if (event instanceof EntityPushedByEntityAttackEvent wind
          && wind.getPushedBy() instanceof org.bukkit.entity.WindCharge charge
          && charge.getShooter() instanceof Player shooter
          && shooter.equals(player)
          && guard.arenaMovement(player, charge.getLocation())) return;
      if (!(event instanceof EntityPushedByEntityAttackEvent pushed)
          || guard
              .culprit(pushed.getPushedBy())
              .filter(found -> guard.arenaFight(found, player))
              .isEmpty()) {
        event.setCancelled(true);
      }
      return;
    }
    if (event instanceof EntityPushedByEntityAttackEvent pushed) {
      var culprit = guard.culprit(pushed.getPushedBy());
      if (culprit.isPresent() && !guard.permitsHarm(culprit.get(), victim, false)) {
        event.setCancelled(true);
      }
      return;
    }
    if (event.getCause() == EntityKnockbackEvent.Cause.EXPLOSION
        && EntityKinds.subject(victim).isPresent()) {
      var land = guard.land(victim);
      event.setCancelled(!Guard.flows(WorldEffect.EXPLOSION, land, land));
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onLightning(LightningStrikeEvent event) {
    if (guard.land(event.getLightning()) instanceof Land.HeritageLand) {
      event.setCancelled(true);
      return;
    }
    if (event.getCause() != LightningStrikeEvent.Cause.TRIDENT) {
      return;
    }
    var lightning = event.getLightning();
    var player = lightning.getCausingPlayer();
    if (player != null
        && !guard.permits(
            player, new Act(Action.DAMAGE_ENTITY, Subject.ENTITY), guard.land(lightning))) {
      event.setCancelled(true);
    }
  }

  private static boolean harmful(Stream<PotionEffect> effects) {
    return effects.anyMatch(
        effect -> effect.getType().getEffectCategory() == PotionEffectType.Category.HARMFUL);
  }
}
