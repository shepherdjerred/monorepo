package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.arena.domain.survival.BossMechanics;
import java.time.Instant;
import java.util.Collection;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.util.Vector;

/** Survival bosses have phases, visible casts, interrupts, safe lanes and recovery windows. */
final class SurvivalBoss {
  private final String id;
  private final LivingEntity entity;
  private final ArenaWorld world;
  private final BossMechanics mechanics;
  private final BlockPos objective;
  private final BossBar bar;
  private final Set<UUID> viewers = new HashSet<>();
  private Instant vulnerableUntil = Instant.MIN;
  private int heartHits;
  private boolean charged;
  private boolean striking;
  private final java.util.function.IntConsumer adds;
  private final int round;
  private final Set<Integer> phases = new HashSet<>();
  private Instant nextBasic;
  private Instant nextVisual = Instant.MIN;
  private java.util.List<Player> audience = java.util.List.of();

  record Spawn(String id, LivingEntity entity, BlockPos objective, int round) {}

  SurvivalBoss(Spawn spawn, ArenaWorld world, Instant now, java.util.function.IntConsumer adds) {
    this.id = spawn.id();
    this.entity = spawn.entity();
    this.world = world;
    this.objective = spawn.objective();
    this.adds = adds;
    this.round = spawn.round();
    nextBasic = now.plusSeconds(2);
    mechanics = new BossMechanics(id, now);
    entity.customName(Component.text(name()));
    entity.setCustomNameVisible(true);
    bar =
        BossBar.bossBar(Component.text(name()), 1, BossBar.Color.PURPLE, BossBar.Overlay.PROGRESS);
  }

  LivingEntity entity() {
    return entity;
  }

  String id() {
    return id;
  }

  boolean alive() {
    return entity.isValid() && !entity.isDead();
  }

  boolean protectedNow(Instant now) {
    return id.equals("heartwood") && !now.isBefore(vulnerableUntil);
  }

  double damageMultiplier(Instant now) {
    return now.isBefore(vulnerableUntil) ? 1.5 : 1;
  }

  double damageLimit() {
    var maximum = java.util.Objects.requireNonNull(entity.getAttribute(Attribute.MAX_HEALTH));
    return mechanics.damageLimit(entity.getHealth(), maximum.getValue());
  }

  boolean charged() {
    return charged;
  }

  boolean striking() {
    return striking;
  }

  java.util.Optional<BossMechanics.Cast> cast() {
    return mechanics.cast();
  }

  String name() {
    return switch (id) {
      case "gale-sovereign" -> ArenaCopy.survivalBossNameGaleSovereign();
      case "hexmaster" -> ArenaCopy.survivalBossNameHexmaster();
      case "ravager" -> ArenaCopy.survivalBossNameRavager();
      case "heartwood" -> ArenaCopy.survivalBossNameHeartwood();
      case "warden" -> ArenaCopy.survivalBossNameWarden();
      case "furnace-colossus" -> ArenaCopy.survivalBossNameFurnaceColossus();
      default -> throw new IllegalStateException("Unchecked boss " + id);
    };
  }

  void tick(Instant now, Collection<Player> fighters, Collection<Player> audience) {
    syncAudience(audience);
    charged = false;
    var max = entity.getAttribute(Attribute.MAX_HEALTH);
    if (max == null) {
      throw new IllegalStateException("Boss has no health attribute");
    }
    var fraction = alive() ? entity.getHealth() / max.getValue() : 0;
    bar.progress((float) Math.clamp(fraction, 0, 1));
    var immunity = id.equals("gale-sovereign") ? ArenaCopy.survivalBossBarRangedImmunity() : "";
    var recovery = now.isBefore(vulnerableUntil) ? ArenaCopy.survivalBossBarRecovery() : "";
    var phase = mechanics.phase(fraction);
    var casting =
        mechanics
            .cast()
            .map(c ->
                ArenaCopy.survivalBossBarCasting(
                    c.shape().label(),
                    String.format(
                        java.util.Locale.ROOT,
                        "%.1f",
                        Math.max(
                            0, java.time.Duration.between(now, c.impact()).toMillis() / 1000.0))))
            .orElse("");
    bar.name(
        Component.text(ArenaCopy.survivalBossBarTitle(name(), phase, immunity, recovery, casting)));
    audience.forEach(this::show);
    if (!alive() || fighters.isEmpty()) {
      return;
    }
    var target =
        fighters.stream()
            .min(
                java.util.Comparator.comparingDouble(
                    p -> Places.at(p).distanceSquared(entity.getLocation())))
            .orElseThrow();
    if (phases.add(phase)) adds.accept(phase);
    if (mechanics.begin(
        now, Places.point(entity.getLocation()), Places.point(Places.at(target)), fraction)) {
      audience.forEach(player -> {
        Texts.info(
            player,
            ArenaCopy.survivalBossCastWarning(
                name(), mechanics.cast().orElseThrow().shape().label(), mechanics.phase(fraction)));
        player.playSound(entity.getLocation(), Sound.BLOCK_NOTE_BLOCK_BELL, 1, 0.6f);
      });
    }
    if (!now.isBefore(nextVisual)) {
      nextVisual = now.plusMillis(250);
      mechanics.cast().ifPresent(cast -> telegraph(cast, now));
      if (id.equals("heartwood") || (id.equals("hexmaster") && mechanics.cast().isPresent()))
        world
            .world()
            .spawnParticle(
                Particle.END_ROD,
                Places.location(world.world(), objective.center()),
                8,
                .5,
                1,
                .5,
                0);
    }
    mechanics.impact(now).ifPresent(cast -> impact(cast, fighters, now));
    basic(target, now);
  }

  private void syncAudience(Collection<Player> current) {
    for (var player : audience) {
      if (!current.contains(player)) {
        viewers.remove(player.getUniqueId());
        world.bossBars().hide(player, bar);
      }
    }
    audience = java.util.List.copyOf(current);
  }

  private void show(Player player) {
    world.bossBars().show(player, bar);
    if (!viewers.add(player.getUniqueId())) return;
    if (id.equals("gale-sovereign")) Texts.info(player, ArenaCopy.survivalBossGaleIntro());
  }

  private void telegraph(BossMechanics.Cast cast, Instant now) {
    var marked = new HashSet<BlockPos>();
    var imminent = !now.isBefore(cast.impact().minusSeconds(1));
    telegraphAt(cast, cast.origin(), 28, marked);
    telegraphAt(cast, cast.aim(), 12, marked);
    for (var player : audience) {
      var particles =
          marked.stream()
              .map(p -> Places.location(world.world(), p.center()).add(0, .12, 0))
              .filter(at -> at.distanceSquared(Places.at(player)) <= 900)
              .sorted(
                  java.util.Comparator.comparingDouble(at -> at.distanceSquared(Places.at(player))))
              .limit(64)
              .toList();
      particles.forEach(at ->
          player.spawnParticle(
              imminent ? Particle.SOUL_FIRE_FLAME : Particle.FLAME, at, 2, .12, .05, .12, 0));
      player.spawnParticle(
          Particle.ENCHANT,
          Places.location(world.world(), cast.origin()).add(0, 1.3, 0),
          12,
          .6,
          .8,
          .6,
          .02);
      if (imminent)
        player.playSound(
            Places.location(world.world(), cast.origin()), Sound.BLOCK_NOTE_BLOCK_HAT, .45f, 1.5f);
    }
  }

  private void telegraphAt(
      BossMechanics.Cast cast,
      com.shepherdjerred.thestorm.arena.domain.geometry.Point center,
      int radius,
      Set<BlockPos> marked) {
    for (var x = -radius; x <= radius; x += 2) {
      for (var z = -radius; z <= radius; z += 2) {
        var point =
            new com.shepherdjerred.thestorm.arena.domain.geometry.Point(
                center.x() + x, cast.aim().y(), center.z() + z);
        var surface = surface(point);
        if (surface.isPresent()
            && cast.hits(Places.point(surface.orElseThrow()))
            && visible(cast.origin(), surface.orElseThrow()))
          marked.add(Places.pos(surface.orElseThrow().getBlock()));
      }
    }
  }

  private java.util.Optional<org.bukkit.Location> surface(
      com.shepherdjerred.thestorm.arena.domain.geometry.Point point) {
    var at = Places.location(world.world(), point);
    for (var step = 0; step <= 16; step++) {
      var offset = step % 2 == 0 ? step / 2 : -(step + 1) / 2;
      var floor =
          world.world().getBlockAt(at.getBlockX(), at.getBlockY() + offset - 1, at.getBlockZ());
      var feet = floor.getRelative(org.bukkit.block.BlockFace.UP);
      if (floor.isCollidable()
          && feet.isPassable()
          && feet.getRelative(org.bukkit.block.BlockFace.UP).isPassable())
        return java.util.Optional.of(feet.getLocation().add(.5, 0, .5));
    }
    return java.util.Optional.empty();
  }

  private void impact(BossMechanics.Cast cast, Collection<Player> fighters, Instant now) {
    world
        .world()
        .spawnParticle(
            Particle.EXPLOSION,
            Places.location(world.world(), cast.aim()).add(0, .3, 0),
            8,
            2,
            .2,
            2,
            0);
    for (var player : fighters) {
      strike(cast, player);
    }
    world
        .world()
        .playSound(
            Places.location(world.world(), cast.aim()), Sound.ENTITY_GENERIC_EXPLODE, .8f, .7f);
    if (cast.shape() == BossMechanics.Shape.WARDED_ADDS) adds.accept(2);
    if (cast.shape() == BossMechanics.Shape.CHARGE) {
      var location = Places.location(world.world(), cast.aim());
      if (world.contains(location) && location.getBlock().isPassable()) {
        entity.teleport(location);
      }
      vulnerableUntil = now.plusSeconds(5);
      charged = true;
      entity.setVelocity(new Vector());
    }
    vulnerableUntil = now.plusSeconds(cast.shape() == BossMechanics.Shape.CHARGE ? 5 : 4);
    audience.forEach(p -> Texts.info(p, ArenaCopy.survivalBossRecoveryNow(name())));
  }

  private void strike(BossMechanics.Cast cast, Player player) {
    if (!cast.hits(Places.point(Places.at(player))) || !visible(cast.origin(), Places.at(player))) {
      return;
    }
    if (!damage(player, BossMechanics.damage(round, cast.phase()))) {
      player.playSound(Places.at(player), Sound.ITEM_SHIELD_BLOCK, .6f, .8f);
      Texts.info(player, ArenaCopy.survivalBossCastBlocked());
      return;
    }
    effects(cast, player);
    player.spawnParticle(
        Particle.DAMAGE_INDICATOR, Places.at(player).add(0, 1, 0), 12, .35, .4, .35, .1);
    Texts.info(player, ArenaCopy.survivalBossCastHit(cast.shape().label()));
  }

  private boolean damage(Player player, double amount) {
    var health = player.getHealth();
    var absorption = player.getAbsorptionAmount();
    var mode = player.getGameMode();
    striking = true;
    try {
      player.damage(amount * (round == 5 ? .85 : 1), entity);
    } finally {
      striking = false;
    }
    return player.getHealth() != health
        || player.getAbsorptionAmount() < absorption
        || player.getGameMode() != mode;
  }

  private boolean visible(
      com.shepherdjerred.thestorm.arena.domain.geometry.Point origin, org.bukkit.Location target) {
    var from = Places.location(world.world(), origin).add(0, 1, 0);
    var to = target.clone().add(0, 1, 0);
    var direction = to.toVector().subtract(from.toVector());
    var length = direction.length();
    return length < .01
        || world
                .world()
                .rayTraceBlocks(
                    from, direction.normalize(), length, org.bukkit.FluidCollisionMode.NEVER, true)
            == null;
  }

  private void basic(Player target, Instant now) {
    if (mechanics.cast().isPresent() || now.isBefore(vulnerableUntil) || now.isBefore(nextBasic))
      return;
    var ranged = id.equals("gale-sovereign") || id.equals("hexmaster");
    if (entity.getLocation().distanceSquared(Places.at(target)) > (ranged ? 144 : 10)
        || !entity.hasLineOfSight(target)) return;
    nextBasic = now.plusSeconds(2);
    if (damage(target, Math.min(6, 2 + Math.max(0, round - 5) / 10.0))) {
      target.spawnParticle(
          Particle.DAMAGE_INDICATOR, Places.at(target).add(0, 1, 0), 6, .2, .3, .2, .05);
      target.playSound(Places.at(target), Sound.ENTITY_PLAYER_HURT, .5f, .8f);
    }
  }

  private void effects(BossMechanics.Cast cast, Player player) {
    if (cast.shape() == BossMechanics.Shape.WIND_LANES
        || cast.shape() == BossMechanics.Shape.WIND_BARRAGE
        || cast.shape() == BossMechanics.Shape.SLAM
        || cast.shape() == BossMechanics.Shape.VORTEX) {
      var push =
          cast.shape() == BossMechanics.Shape.VORTEX
              ? Places.location(world.world(), cast.aim())
                  .toVector()
                  .subtract(Places.at(player).toVector())
              : Places.at(player)
                  .toVector()
                  .subtract(Places.location(world.world(), cast.origin()).toVector());
      if (push.lengthSquared() > 0.01) {
        player.setVelocity(push.normalize().multiply(1.2).setY(0.5));
      }
    }
    var slow =
        switch (cast.shape()) {
          case ROOTS, ENTANGLE, RITUAL, SILENCE -> true;
          default -> false;
        };
    if (slow)
      player.addPotionEffect(
          new org.bukkit.potion.PotionEffect(org.bukkit.potion.PotionEffectType.SLOWNESS, 60, 1));
    if (cast.shape() == BossMechanics.Shape.RITUAL || cast.shape() == BossMechanics.Shape.SILENCE)
      player.addPotionEffect(
          new org.bukkit.potion.PotionEffect(org.bukkit.potion.PotionEffectType.WEAKNESS, 80, 0));
  }

  boolean objective(Player player, BlockPos block, Instant now, Runnable credit) {
    if (!objective.equals(block)
        || Places.at(player).distanceSquared(Places.location(world.world(), block.center())) > 25) {
      return false;
    }
    if (id.equals("hexmaster")) {
      if (mechanics.interrupt(now)) {
        credit.run();
        vulnerableUntil = now.plusSeconds(8);
        Texts.info(player, ArenaCopy.survivalBossRitualInterrupted());
        world
            .world()
            .spawnParticle(
                Particle.WAX_OFF,
                Places.location(world.world(), block.center()),
                24,
                .7,
                .7,
                .7,
                .05);
        player.playSound(entity.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_BREAK, .8f, 1.2f);
      } else {
        Texts.info(player, ArenaCopy.survivalBossRitualHint());
      }
      return true;
    }
    if (id.equals("heartwood")) {
      credit.run();
      heartHits++;
      if (heartHits >= 3) {
        heartHits = 0;
        vulnerableUntil = now.plusSeconds(8);
        entity.setHealth(
            Math.max(
                0,
                entity.getHealth()
                    - Math.min(
                        java.util.Objects.requireNonNull(entity.getAttribute(Attribute.MAX_HEALTH))
                                .getValue()
                            * .2,
                        damageLimit())));
        Texts.info(player, ArenaCopy.survivalBossHeartBroken());
      }
      return true;
    }
    return false;
  }

  void end() {
    viewers.forEach(id -> {
      var player = entity.getServer().getPlayer(id);
      if (player != null) {
        world.bossBars().hide(player, bar);
      }
    });
    viewers.clear();
  }
}
