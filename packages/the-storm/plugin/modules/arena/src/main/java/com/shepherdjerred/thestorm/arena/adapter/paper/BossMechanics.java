package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.boss.BossMechanicRules;
import com.shepherdjerred.thestorm.arena.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.arena.domain.geometry.Point;
import com.shepherdjerred.thestorm.arena.domain.wave.AbilitySpec;
import com.shepherdjerred.thestorm.arena.domain.wave.BossOrder;
import java.time.Duration;
import java.time.Instant;
import java.util.Collection;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Color;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.Vector;
import org.jspecify.annotations.Nullable;

/**
 * Coordinates the 8 unique Zelda-style Colosseum boss mechanics: Solar Obelisks, Gale Barrier &
 * Updrafts, Hall of Mirrors, Heart Spore Tether & Root Snare, Storm Conduit Overload, Ravager
 * Pillar-Crash Bull Charge, Colossus Jumpable Shockwaves & Ankle Topple, and Warden Sculk
 * Resonance.
 */
final class BossMechanics {

  private static final int TICKS_PER_SECOND = 20;

  record DamageDecision(boolean cancel, double multiplier) {
    static final DamageDecision NORMAL = new DamageDecision(false, 1.0);
    static final DamageDecision CANCELLED = new DamageDecision(true, 0.0);
  }

  private record MirrorChannel(Instant detonatesAt, double radius, double damage) {}

  private record BullCharge(Vector direction, Instant endsAt, double stunSeconds) {}

  private final LivingEntity boss;
  private final BossOrder order;
  private final ArenaWorld arena;
  private final BossStructures structures;
  private final BossArenaHazards hazards;
  private Instant stunnedUntil = Instant.MIN;
  private double vulnerableMultiplier = 1.0;
  private Instant galeBarrierUntil = Instant.MIN;
  private double galeStunSeconds = 5.0;
  private double obeliskRadius = 12.0;
  private double obeliskStunSeconds = 4.0;
  private double conduitRadius = 5.0;
  private double conduitStunSeconds = 4.0;
  private @Nullable MirrorChannel mirrorChannel;
  private @Nullable BullCharge bullCharge;
  private Instant ankleWindowUntil = Instant.MIN;
  private int ankleHits;

  BossMechanics(LivingEntity boss, BossOrder order, ArenaWorld arena) {
    this.boss = boss;
    this.order = order;
    this.arena = arena;
    this.structures = new BossStructures(arena);
    this.hazards = new BossArenaHazards(arena, boss);
  }

  boolean isMirage(Entity entity) {
    return hazards.isMirage(entity);
  }

  void popMirage(LivingEntity entity, Player attacker) {
    hazards.popMirage(entity, attacker);
  }

  boolean isFallImmune(UUID player, Instant now) {
    return hazards.isFallImmune(player, now);
  }

  boolean isStunned(Instant now) {
    return now.isBefore(stunnedUntil);
  }

  /** Executes one of the 8 unique boss mechanics when its cast telegraph completes. */
  void trigger(AbilitySpec ability, Collection<Player> fighters, Point origin, Instant now) {
    switch (ability.type()) {
      case SOLAR_OBELISKS -> startSolarObelisks(ability);
      case GALE_BARRIER -> startGaleBarrier(ability, now);
      case HALL_OF_MIRRORS -> startHallOfMirrors(ability, now);
      case ROOT_SNARE -> resolveRootSnare(ability, fighters, origin);
      case STORM_CONDUITS -> startStormConduits(ability);
      case PILLAR_CHARGE -> startBullCharge(ability, fighters, now);
      case SHOCKWAVE_RINGS -> startShockwaves(ability, origin, now);
      case SCULK_RESONANCE -> startSculkResonance(ability, fighters, origin, now);
      default -> {
        // Handled by BossFight's core abilities.
      }
    }
  }

  /** Updates all ongoing boss mechanics every 250ms tick. */
  void tick(
      Instant now, Collection<Player> fighters, Optional<BlockPos> heartBlock, double damageScale) {
    structures.pulse(boss.getLocation());
    hazards.tick(now, fighters, damageScale);
    heartBlock.ifPresent(pos ->
        structures.drawTether(
            boss.getLocation().add(0, 1.2, 0),
            Places.location(arena.world(), pos.center()).add(0, 0.5, 0),
            Particle.HAPPY_VILLAGER));
    if (structures.hasAny(BossStructures.Kind.SOLAR_OBELISK)) {
      tickSolarObelisks(fighters);
    }
    if (now.isBefore(galeBarrierUntil)) {
      boss.getWorld()
          .spawnParticle(Particle.CLOUD, boss.getLocation().add(0, 1.0, 0), 8, 0.7, 0.6, 0.7, 0.02);
    }
    tickMirrorChannel(now, fighters, damageScale);
    tickBullCharge(now, fighters, damageScale);
    if (now.isBefore(stunnedUntil)) {
      boss.getWorld()
          .spawnParticle(Particle.CRIT, boss.getLocation().add(0, 2.0, 0), 4, 0.5, 0.2, 0.5, 0.05);
    }
  }

  /**
   * Called when Warlord Gorrak fires Lightning Aura or Chain Lightning: checks Conduit overload.
   */
  void onLightningCast(Collection<Player> fighters, Instant now) {
    if (!structures.consumeNear(
        BossStructures.Kind.STORM_CONDUIT, boss.getLocation(), conduitRadius)) {
      return;
    }
    boss.getWorld().strikeLightningEffect(boss.getLocation());
    var max = boss.getAttribute(Attribute.MAX_HEALTH);
    var selfDamage = (max == null ? boss.getHealth() : max.getValue()) * 0.08;
    boss.setHealth(Math.max(1.0, boss.getHealth() - selfDamage));
    stun(now, conduitStunSeconds, BossMechanicRules.STUNNED_DAMAGE_MULTIPLIER);
    fighters.forEach(player ->
        Texts.info(
            player,
            order.boss().name()
                + "'s Storm Conduit overloaded its armor! Stunned for "
                + (int) conduitStunSeconds
                + "s!"));
  }

  /** Handles a fighter punching a boss structure block (Obelisk or Sculk Resonator). */
  boolean hitStructure(BlockPos pos, Player hitter, Collection<Player> fighters, Instant now) {
    var result = structures.hit(pos);
    if (result.isEmpty()) {
      return false;
    }
    var hit = result.orElseThrow();
    if (!hit.broken()) {
      return true;
    }
    if (hit.kind() == BossStructures.Kind.SOLAR_OBELISK && hit.allBroken()) {
      stun(now, obeliskStunSeconds, BossMechanicRules.STUNNED_DAMAGE_MULTIPLIER);
      fighters.forEach(player ->
          Texts.info(
              player,
              "All Solar Obelisks shattered! "
                  + order.boss().name()
                  + " is stunned for "
                  + (int) obeliskStunSeconds
                  + "s (1.5x damage)!"));
    } else if (hit.kind() == BossStructures.Kind.SCULK_RESONATOR) {
      structures.removeKind(BossStructures.Kind.SCULK_RESONATOR);
      fighters.forEach(player -> {
        player.removePotionEffect(PotionEffectType.DARKNESS);
        Texts.info(
            player,
            hitter.getName()
                + " shattered a Sculk Resonator! Darkness cleared and "
                + order.boss().name()
                + " is exposed!");
      });
      expose(now, 5.0, BossMechanicRules.EXPOSED_DAMAGE_MULTIPLIER);
    }
    return true;
  }

  /**
   * Evaluates boss damage interception: Gale Barrier, Hall of Mirrors interrupt, Ankle Topple,
   * Stun.
   */
  DamageDecision onBossDamaged(
      Player attacker, boolean melee, Collection<Player> fighters, Instant now) {
    if (now.isBefore(galeBarrierUntil)) {
      var aerial =
          Places.at(attacker).clone().subtract(0, 0.25, 0).getBlock().isPassable()
              || attacker.getFallDistance() > 0.3f;
      if (melee && !aerial) {
        boss.getWorld()
            .spawnParticle(Particle.CLOUD, boss.getLocation().add(0, 1, 0), 14, 0.6, 0.6, 0.6, 0.1);
        boss.getWorld().playSound(boss.getLocation(), Sound.ITEM_SHIELD_BLOCK, 1.0f, 1.4f);
        Texts.info(
            attacker,
            "Gale Barrier deflected your strike! Ride an Updraft Geyser or shoot it to shatter!");
        return DamageDecision.CANCELLED;
      }
      galeBarrierUntil = Instant.MIN;
      stun(now, galeStunSeconds, BossMechanicRules.STUNNED_DAMAGE_MULTIPLIER);
      fighters.forEach(p ->
          Texts.info(
              p,
              attacker.getName()
                  + " shattered the Gale Barrier! "
                  + order.boss().name()
                  + " crashes down stunned!"));
      return new DamageDecision(false, BossMechanicRules.STUNNED_DAMAGE_MULTIPLIER);
    }
    if (mirrorChannel != null) {
      mirrorChannel = null;
      hazards.clearMirages();
      stun(now, 4.0, BossMechanicRules.STUNNED_DAMAGE_MULTIPLIER);
      fighters.forEach(p ->
          Texts.info(
              p,
              attacker.getName()
                  + " struck the real "
                  + order.boss().name()
                  + "! Hex Ruin cancelled and boss stunned!"));
      return new DamageDecision(false, BossMechanicRules.STUNNED_DAMAGE_MULTIPLIER);
    }
    if (now.isBefore(ankleWindowUntil)) {
      ankleHits++;
      if (ankleHits >= 6) {
        ankleWindowUntil = Instant.MIN;
        ankleHits = 0;
        stun(now, 4.0, BossMechanicRules.STUNNED_DAMAGE_MULTIPLIER);
        fighters.forEach(p ->
            Texts.info(
                p,
                order.boss().name()
                    + " toppled from ankle strikes! Vulnerable for 4s (1.5x damage)!"));
      }
    }
    if (now.isBefore(stunnedUntil)) {
      return new DamageDecision(false, vulnerableMultiplier);
    }
    return DamageDecision.NORMAL;
  }

  void end() {
    structures.clear();
    hazards.clear();
    mirrorChannel = null;
    bullCharge = null;
  }

  private void startSolarObelisks(AbilitySpec ability) {
    obeliskRadius = ability.radius();
    obeliskStunSeconds = ability.power();
    structures.place(BossStructures.Kind.SOLAR_OBELISK, ability.count());
  }

  private void tickSolarObelisks(Collection<Player> fighters) {
    boss.addPotionEffect(new PotionEffect(PotionEffectType.RESISTANCE, 30, 0, false, false));
    boss.addPotionEffect(new PotionEffect(PotionEffectType.REGENERATION, 30, 0, false, false));
    var center = boss.getLocation();
    var sq = obeliskRadius * obeliskRadius;
    for (var fighter : fighters) {
      var at = Places.at(fighter);
      if (at.getWorld().equals(center.getWorld()) && at.distanceSquared(center) <= sq) {
        var pull = center.toVector().subtract(at.toVector()).setY(0);
        if (pull.lengthSquared() > 4.0) {
          fighter.setVelocity(fighter.getVelocity().add(pull.normalize().multiply(0.14)));
        }
      }
    }
  }

  private void startGaleBarrier(AbilitySpec ability, Instant now) {
    galeStunSeconds = ability.power();
    galeBarrierUntil = now.plusSeconds(12);
    hazards.spawnUpdrafts(ability.count(), galeBarrierUntil);
    boss.getWorld().playSound(boss.getLocation(), Sound.ENTITY_BREEZE_CHARGE, 1.0f, 1.0f);
  }

  private void startHallOfMirrors(AbilitySpec ability, Instant now) {
    hazards.spawnMirages(order.boss().mob(), ability.count());
    var relocate = arena.mobSpawnBlock(arena.randomMobSpawn()).center();
    boss.teleport(Places.location(arena.world(), relocate));
    mirrorChannel = new MirrorChannel(now.plusSeconds(6), ability.radius(), ability.power());
    boss.getWorld().playSound(boss.getLocation(), Sound.ENTITY_EVOKER_PREPARE_SUMMON, 1.0f, 0.9f);
  }

  private void tickMirrorChannel(Instant now, Collection<Player> fighters, double damageScale) {
    var channel = mirrorChannel;
    if (channel == null) {
      return;
    }
    boss.getWorld()
        .spawnParticle(Particle.WITCH, boss.getLocation().add(0, 1.4, 0), 8, 0.35, 0.4, 0.35, 0.02);
    if (now.isBefore(channel.detonatesAt())) {
      return;
    }
    mirrorChannel = null;
    hazards.clearMirages();
    var center = boss.getLocation();
    var sq = channel.radius() * channel.radius();
    center
        .getWorld()
        .spawnParticle(Particle.EXPLOSION, center.clone().add(0, 1, 0), 3, 1.0, 0.5, 1.0, 0);
    for (var fighter : fighters) {
      if (Places.at(fighter).distanceSquared(center) <= sq) {
        fighter.damage(channel.damage() * damageScale, boss);
      }
    }
  }

  private void resolveRootSnare(AbilitySpec ability, Collection<Player> fighters, Point origin) {
    var ticks = (int) Math.round(ability.power() * TICKS_PER_SECOND);
    for (var fighter : fighters) {
      var at = Places.point(Places.at(fighter));
      if (BossMechanicRules.hitByRootSnare(origin, at, ability.radius())) {
        fighter.addPotionEffect(new PotionEffect(PotionEffectType.SLOWNESS, ticks, 3));
        fighter
            .getWorld()
            .spawnParticle(
                Particle.COMPOSTER, Places.at(fighter).add(0, 0.2, 0), 14, 0.6, 0.2, 0.6, 0.02);
      }
    }
  }

  private void startStormConduits(AbilitySpec ability) {
    conduitRadius = ability.radius();
    conduitStunSeconds = ability.power();
    structures.place(BossStructures.Kind.STORM_CONDUIT, ability.count());
  }

  private void startBullCharge(AbilitySpec ability, Collection<Player> fighters, Instant now) {
    var target = nearestFighter(fighters);
    if (target == null) {
      return;
    }
    var dir = Places.at(target).toVector().subtract(boss.getLocation().toVector()).setY(0);
    if (dir.lengthSquared() < 0.01) {
      return;
    }
    dir.normalize();
    drawSightline(boss.getLocation(), dir, ability.radius());
    bullCharge = new BullCharge(dir, now.plusMillis(1600), ability.power());
    boss.getWorld().playSound(boss.getLocation(), Sound.ENTITY_RAVAGER_ROAR, 1.0f, 0.9f);
  }

  private void tickBullCharge(Instant now, Collection<Player> fighters, double damageScale) {
    var charge = bullCharge;
    if (charge == null) {
      return;
    }
    if (!now.isBefore(charge.endsAt())) {
      bullCharge = null;
      return;
    }
    var ahead = boss.getLocation().clone().add(charge.direction().clone().multiply(1.4));
    if (!ahead.getBlock().isPassable() || !ahead.clone().add(0, 1, 0).getBlock().isPassable()) {
      bullCharge = null;
      boss.setVelocity(new Vector(0, 0, 0));
      stun(now, charge.stunSeconds(), BossMechanicRules.STUNNED_DAMAGE_MULTIPLIER);
      boss.getWorld().playSound(boss.getLocation(), Sound.BLOCK_ANVIL_LAND, 1.0f, 0.7f);
      boss.getWorld()
          .spawnParticle(
              Particle.ANGRY_VILLAGER, boss.getLocation().add(0, 1.8, 0), 12, 0.6, 0.4, 0.6, 0);
      fighters.forEach(p ->
          Texts.info(
              p,
              order.boss().name()
                  + " crashed into a pillar and is stunned for "
                  + (int) charge.stunSeconds()
                  + "s (1.5x damage)!"));
      return;
    }
    boss.setVelocity(charge.direction().clone().multiply(0.95).setY(0.05));
    for (var fighter : fighters) {
      if (Places.at(fighter).distanceSquared(boss.getLocation()) <= 4.0) {
        fighter.damage(6.0 * damageScale, boss);
        fighter.setVelocity(charge.direction().clone().multiply(1.1).setY(0.35));
      }
    }
  }

  private void startShockwaves(AbilitySpec ability, Point origin, Instant now) {
    hazards.launchRing(origin, ability.radius(), ability.power());
    if (ability.count() >= 2) {
      var _ =
          arena
              .context()
              .scheduler()
              .runOnMainThreadLater(
                  Duration.ofMillis(900),
                  () -> {
                    if (boss.isValid() && !boss.isDead()) {
                      hazards.launchRing(
                          Places.point(boss.getLocation()), ability.radius(), ability.power());
                    }
                  });
    }
    ankleWindowUntil = now.plusSeconds(5);
    ankleHits = 0;
  }

  private void startSculkResonance(
      AbilitySpec ability, Collection<Player> fighters, Point origin, Instant now) {
    structures.place(BossStructures.Kind.SCULK_RESONATOR, ability.count());
    fighters.forEach(p ->
        p.addPotionEffect(new PotionEffect(PotionEffectType.DARKNESS, 6 * TICKS_PER_SECOND, 0)));
    var target = nearestFighter(fighters);
    if (target != null) {
      hazards.scheduleCorridor(
          new BossArenaHazards.CorridorOrder(
              origin, Places.point(Places.at(target)), ability.radius(), ability.power()),
          now.plusSeconds(2));
    }
  }

  private void stun(Instant now, double seconds, double multiplier) {
    var ticks = (int) Math.round(seconds * TICKS_PER_SECOND);
    stunnedUntil = now.plusMillis(Math.round(seconds * 1000));
    vulnerableMultiplier = multiplier;
    boss.addPotionEffect(new PotionEffect(PotionEffectType.SLOWNESS, ticks, 5));
    boss.addPotionEffect(new PotionEffect(PotionEffectType.WEAKNESS, ticks, 2));
    boss.addPotionEffect(new PotionEffect(PotionEffectType.GLOWING, ticks, 0));
    boss.getWorld().playSound(boss.getLocation(), Sound.BLOCK_BELL_USE, 1.0f, 1.2f);
  }

  private void expose(Instant now, double seconds, double multiplier) {
    var ticks = (int) Math.round(seconds * TICKS_PER_SECOND);
    stunnedUntil = now.plusMillis(Math.round(seconds * 1000));
    vulnerableMultiplier = multiplier;
    boss.addPotionEffect(new PotionEffect(PotionEffectType.GLOWING, ticks, 0));
  }

  private void drawSightline(Location origin, Vector dir, double length) {
    var dust = new Particle.DustOptions(Color.RED, 1.4f);
    for (var step = 1.0; step <= length; step += 1.0) {
      var p = origin.clone().add(dir.clone().multiply(step)).add(0, 1.2, 0);
      arena.world().spawnParticle(Particle.DUST, p, 1, 0, 0, 0, 0, dust);
    }
  }

  private @Nullable Player nearestFighter(Collection<Player> fighters) {
    Player best = null;
    var bestSq = Double.MAX_VALUE;
    var at = boss.getLocation();
    for (var fighter : fighters) {
      if (!fighter.isValid() || fighter.isDead()) {
        continue;
      }
      var sq = Places.at(fighter).distanceSquared(at);
      if (sq < bestSq) {
        bestSq = sq;
        best = fighter;
      }
    }
    return best;
  }
}
