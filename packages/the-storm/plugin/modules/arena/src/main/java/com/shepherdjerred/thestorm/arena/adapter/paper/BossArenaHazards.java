package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.boss.BossMechanicRules;
import com.shepherdjerred.thestorm.arena.domain.geometry.Point;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.util.Vector;

/**
 * Spatial boss hazards that live across ticks: Updraft Geysers (W20), Mirage Clones (W30),
 * expanding jumpable Shockwave Rings (W70) and Sonic Corridors (W72).
 */
final class BossArenaHazards {

  private record Updraft(Location center, Instant expires) {}

  private static final class ShockwaveRing {
    final Point origin;
    final double maxRadius;
    final double damage;
    final Set<UUID> hit = new HashSet<>();
    double currentRadius = 2.0;

    ShockwaveRing(Point origin, double maxRadius, double damage) {
      this.origin = origin;
      this.maxRadius = maxRadius;
      this.damage = damage;
    }
  }

  private record SonicCorridor(BossMechanicRules.Beam beam, double damage, Instant firesAt) {}

  private final ArenaWorld arena;
  private final LivingEntity boss;
  private final List<Updraft> updrafts = new ArrayList<>();
  private final List<LivingEntity> mirages = new ArrayList<>();
  private final List<ShockwaveRing> rings = new ArrayList<>();
  private final List<SonicCorridor> corridors = new ArrayList<>();
  private final Map<UUID, Instant> fallImmuneUntil = new HashMap<>();

  BossArenaHazards(ArenaWorld arena, LivingEntity boss) {
    this.arena = arena;
    this.boss = boss;
  }

  boolean isFallImmune(UUID player, Instant now) {
    var until = fallImmuneUntil.get(player);
    return until != null && now.isBefore(until);
  }

  boolean isMirage(Entity entity) {
    return mirages.contains(entity);
  }

  void popMirage(LivingEntity mirage, Player attacker) {
    if (!mirages.remove(mirage)) {
      return;
    }
    var loc = mirage.getLocation();
    loc.getWorld().spawnParticle(Particle.WITCH, loc.clone().add(0, 1, 0), 26, 0.5, 0.7, 0.5, 0.05);
    loc.getWorld().playSound(loc, Sound.ENTITY_ENDERMAN_TELEPORT, 0.9f, 1.4f);
    mirage.remove();
    Texts.info(attacker, "That was a mirage! Find the Hexmaster trailing purple runes.");
  }

  void clearMirages() {
    mirages.forEach(Entity::remove);
    mirages.clear();
  }

  void spawnUpdrafts(int count, Instant expires) {
    updrafts.clear();
    var total = arena.definition().mobSpawns().size();
    for (var i = 0; i < Math.min(count, total); i++) {
      var spot = arena.mobSpawnBlock(arena.randomMobSpawn()).center();
      updrafts.add(new Updraft(Places.location(arena.world(), spot), expires));
    }
  }

  void spawnMirages(String mobId, int count) {
    clearMirages();
    for (var i = 0; i < count; i++) {
      var spot = arena.mobSpawnBlock(arena.randomMobSpawn()).center();
      var loc = Places.location(arena.world(), spot);
      arena.spawnMirage(mobId, loc).ifPresent(mirages::add);
    }
  }

  void launchRing(Point origin, double maxRadius, double damage) {
    rings.add(new ShockwaveRing(origin, maxRadius, damage));
  }

  record CorridorOrder(Point origin, Point toward, double length, double damage) {}

  void scheduleCorridor(CorridorOrder order, Instant firesAt) {
    var dx = order.toward().x() - order.origin().x();
    var dz = order.toward().z() - order.origin().z();
    var norm = Math.hypot(dx, dz);
    if (norm < 0.01) {
      dx = 1.0;
      dz = 0.0;
    } else {
      dx /= norm;
      dz /= norm;
    }
    corridors.add(
        new SonicCorridor(
            new BossMechanicRules.Beam(order.origin(), dx, dz, order.length()),
            order.damage(),
            firesAt));
  }

  void tick(Instant now, Collection<Player> fighters, double damageScale) {
    tickUpdrafts(now, fighters);
    tickRings(fighters, damageScale);
    tickCorridors(now, fighters, damageScale);
    mirages.removeIf(mob -> !mob.isValid() || mob.isDead());
    fallImmuneUntil.entrySet().removeIf(entry -> !now.isBefore(entry.getValue()));
  }

  void clear() {
    updrafts.clear();
    clearMirages();
    rings.clear();
    corridors.clear();
    fallImmuneUntil.clear();
  }

  private void tickUpdrafts(Instant now, Collection<Player> fighters) {
    updrafts.removeIf(updraft -> !now.isBefore(updraft.expires()));
    for (var updraft : updrafts) {
      var loc = updraft.center();
      for (var y = 0.3; y <= 5.5; y += 1.0) {
        arena
            .world()
            .spawnParticle(Particle.CLOUD, loc.clone().add(0, y, 0), 3, 0.5, 0.2, 0.5, 0.02);
      }
      for (var fighter : fighters) {
        var at = Places.at(fighter);
        if (at.getWorld().equals(loc.getWorld())
            && Math.hypot(at.getX() - loc.getX(), at.getZ() - loc.getZ()) <= 2.1
            && Math.abs(at.getY() - loc.getY()) <= 3.0) {
          var v = fighter.getVelocity();
          fighter.setVelocity(new Vector(v.getX(), 0.92, v.getZ()));
          fallImmuneUntil.put(fighter.getUniqueId(), now.plusSeconds(4));
        }
      }
    }
  }

  private void tickRings(Collection<Player> fighters, double damageScale) {
    var iterator = rings.iterator();
    while (iterator.hasNext()) {
      var ring = iterator.next();
      drawRing(ring.origin, ring.currentRadius);
      for (var fighter : fighters) {
        applyRingHit(ring, fighter, damageScale);
      }
      ring.currentRadius += 2.2;
      if (ring.currentRadius > ring.maxRadius) {
        iterator.remove();
      }
    }
  }

  private void applyRingHit(ShockwaveRing ring, Player fighter, double damageScale) {
    if (ring.hit.contains(fighter.getUniqueId())) {
      return;
    }
    var at = Places.point(Places.at(fighter));
    if (!BossMechanicRules.hitByShockwaveRing(ring.origin, at, ring.currentRadius)) {
      return;
    }
    ring.hit.add(fighter.getUniqueId());
    fighter.damage(ring.damage * damageScale, boss);
    var push =
        Places.at(fighter)
            .toVector()
            .subtract(new Vector(ring.origin.x(), ring.origin.y(), ring.origin.z()))
            .setY(0);
    if (push.lengthSquared() > 0.01) {
      fighter.setVelocity(push.normalize().multiply(0.8).setY(0.35));
    }
  }

  private void tickCorridors(Instant now, Collection<Player> fighters, double damageScale) {
    var ready = new ArrayList<SonicCorridor>();
    for (var corridor : corridors) {
      drawCorridor(corridor.beam(), Particle.SCULK_SOUL);
      if (!now.isBefore(corridor.firesAt())) {
        ready.add(corridor);
      }
    }
    corridors.removeAll(ready);
    for (var corridor : ready) {
      var beam = corridor.beam();
      drawCorridor(beam, Particle.SONIC_BOOM);
      arena
          .world()
          .playSound(
              new Location(arena.world(), beam.origin().x(), beam.origin().y(), beam.origin().z()),
              Sound.ENTITY_WARDEN_SONIC_BOOM,
              1.0f,
              1.0f);
      for (var fighter : fighters) {
        var at = Places.point(Places.at(fighter));
        if (BossMechanicRules.hitBySonicCorridor(beam, at)) {
          fighter.damage(corridor.damage() * damageScale, boss);
        }
      }
    }
  }

  private void drawRing(Point origin, double radius) {
    for (var i = 0; i < 28; i++) {
      var angle = i * Math.PI * 2 / 28;
      var point =
          new Location(
              arena.world(),
              origin.x() + Math.cos(angle) * radius,
              origin.y() + 0.35,
              origin.z() + Math.sin(angle) * radius);
      arena.world().spawnParticle(Particle.FLAME, point, 1, 0, 0, 0, 0);
      if (i % 2 == 0) {
        arena.world().spawnParticle(Particle.CAMPFIRE_COSY_SMOKE, point, 1, 0, 0, 0, 0);
      }
    }
  }

  private void drawCorridor(BossMechanicRules.Beam beam, Particle particle) {
    for (var step = 1.0; step <= beam.length(); step += 1.5) {
      var loc =
          new Location(
              arena.world(),
              beam.origin().x() + beam.dirX() * step,
              beam.origin().y() + 1.1,
              beam.origin().z() + beam.dirZ() * step);
      arena.world().spawnParticle(particle, loc, 1, 0.1, 0.1, 0.1, 0);
    }
  }
}
