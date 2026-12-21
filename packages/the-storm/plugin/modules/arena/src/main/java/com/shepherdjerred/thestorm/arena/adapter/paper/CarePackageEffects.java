package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackagePerk;
import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackageState;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.BiConsumer;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Wolf;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.jspecify.annotations.Nullable;

/**
 * Ticking area effects for Care Packages: Cinder Stride, Netherite Crucible, Sky-Beacon and Spirit
 * Hounds.
 */
final class CarePackageEffects {

  private static final int TICKS_PER_SECOND = 20;

  private record CinderTile(UUID owner, Location center, Instant expires) {}

  private record SkyStrike(UUID owner, Location target, Instant resolvesAt) {}

  private record SpectralHound(Wolf wolf, Instant expires) {}

  private final ArenaWorld world;
  private final PaperContext context;
  private final List<CinderTile> cinders = new ArrayList<>();
  private final List<SkyStrike> strikes = new ArrayList<>();
  private final List<SpectralHound> hounds = new ArrayList<>();

  CarePackageEffects(ArenaWorld world, PaperContext context) {
    this.world = world;
    this.context = context;
  }

  void spawnSpiritHound(Player owner, Location at) {
    var wolf = world.spawnTemporaryWolf(owner, at);
    wolf.addPotionEffect(
        new PotionEffect(PotionEffectType.GLOWING, 15 * TICKS_PER_SECOND, 0, false, false));
    wolf.addPotionEffect(
        new PotionEffect(PotionEffectType.SPEED, 15 * TICKS_PER_SECOND, 0, false, false));
    hounds.add(new SpectralHound(wolf, context.time().instant().plusSeconds(15)));
  }

  void dropCinder(Player owner, Instant now) {
    var spot = Places.at(owner).clone();
    cinders.add(new CinderTile(owner.getUniqueId(), spot, now.plusSeconds(3)));
    owner
        .getWorld()
        .spawnParticle(Particle.FLAME, spot.clone().add(0, 0.2, 0), 5, 0.35, 0.05, 0.35, 0.01);
    owner
        .getWorld()
        .spawnParticle(Particle.SNOWFLAKE, spot.clone().add(0, 0.2, 0), 4, 0.35, 0.05, 0.35, 0.01);
  }

  boolean scheduleSkyStrike(Player owner, Instant now) {
    var target = densestCluster();
    if (target == null) {
      return false;
    }
    strikes.add(new SkyStrike(owner.getUniqueId(), target, now.plusMillis(1500)));
    owner.getWorld().playSound(target, Sound.BLOCK_BEACON_ACTIVATE, 0.8f, 1.5f);
    return true;
  }

  void tick(
      Instant now,
      Collection<Player> fighters,
      BiConsumer<LivingEntity, Player> dealCinder,
      BiConsumer<LivingEntity, Player> dealBeacon) {
    tickHounds(now);
    tickCinders(now, fighters, dealCinder);
    tickSkyStrikes(now, fighters, dealBeacon);
  }

  void pulseCrucible(
      Player player, List<LivingEntity> nearby, BiConsumer<LivingEntity, Player> deal) {
    var center = Places.at(player);
    player
        .getWorld()
        .spawnParticle(Particle.LAVA, center.clone().add(0, 0.8, 0), 4, 0.8, 0.3, 0.8, 0);
    nearby.forEach(mob -> {
      mob.setFireTicks(Math.max(mob.getFireTicks(), 40));
      deal.accept(mob, player);
    });
  }

  void leave(UUID id) {
    cinders.removeIf(tile -> tile.owner().equals(id));
    strikes.removeIf(strike -> strike.owner().equals(id));
  }

  void reset() {
    cinders.clear();
    strikes.clear();
    hounds.forEach(hound -> world.removeTemporaryWolf(hound.wolf()));
    hounds.clear();
  }

  private void tickCinders(
      Instant now, Collection<Player> fighters, BiConsumer<LivingEntity, Player> deal) {
    cinders.removeIf(tile -> !now.isBefore(tile.expires()));
    for (var tile : List.copyOf(cinders)) {
      var owner = find(fighters, tile.owner());
      if (owner == null) {
        continue;
      }
      var sq = 1.8 * 1.8;
      for (var mob : world.enemies()) {
        if (mob.getWorld().equals(tile.center().getWorld())
            && mob.getLocation().distanceSquared(tile.center()) <= sq) {
          mob.setFireTicks(Math.max(mob.getFireTicks(), 40));
          mob.addPotionEffect(new PotionEffect(PotionEffectType.SLOWNESS, 30, 1));
          deal.accept(mob, owner);
        }
      }
    }
  }

  private void tickSkyStrikes(
      Instant now, Collection<Player> fighters, BiConsumer<LivingEntity, Player> deal) {
    var ready = new ArrayList<SkyStrike>();
    for (var strike : strikes) {
      drawSkyBeam(strike.target());
      if (!now.isBefore(strike.resolvesAt())) {
        ready.add(strike);
      }
    }
    strikes.removeAll(ready);
    for (var strike : ready) {
      var owner = find(fighters, strike.owner());
      if (owner == null) {
        continue;
      }
      strike.target().getWorld().strikeLightningEffect(strike.target());
      strike
          .target()
          .getWorld()
          .spawnParticle(
              Particle.EXPLOSION, strike.target().clone().add(0, 0.5, 0), 3, 0.8, 0.4, 0.8, 0);
      var sq = 4.5 * 4.5;
      for (var mob : world.enemies()) {
        if (mob.getWorld().equals(strike.target().getWorld())
            && mob.getLocation().distanceSquared(strike.target()) <= sq) {
          deal.accept(mob, owner);
        }
      }
    }
  }

  private void tickHounds(Instant now) {
    var iterator = hounds.iterator();
    while (iterator.hasNext()) {
      var hound = iterator.next();
      if (!hound.wolf().isValid() || hound.wolf().isDead() || !now.isBefore(hound.expires())) {
        world.removeTemporaryWolf(hound.wolf());
        iterator.remove();
      }
    }
  }

  private @Nullable Location densestCluster() {
    var enemies = world.enemies();
    if (enemies.isEmpty()) {
      return null;
    }
    LivingEntity best = null;
    var bestScore = -1;
    for (var mob : enemies) {
      var count = 0;
      for (var other : enemies) {
        if (mob.getLocation().distanceSquared(other.getLocation()) <= 20.25) {
          count++;
        }
      }
      if (count > bestScore) {
        bestScore = count;
        best = mob;
      }
    }
    return best == null ? null : best.getLocation().clone();
  }

  private static void drawSkyBeam(Location target) {
    for (var y = 0.5; y <= 14.0; y += 1.5) {
      target
          .getWorld()
          .spawnParticle(Particle.END_ROD, target.clone().add(0, y, 0), 2, 0.12, 0.1, 0.12, 0);
    }
  }

  private static @Nullable Player find(Collection<Player> fighters, UUID id) {
    for (var fighter : fighters) {
      if (fighter.getUniqueId().equals(id)) {
        return fighter;
      }
    }
    return null;
  }

  static boolean hasAura(Map<UUID, CarePackageState> states, UUID id, CarePackagePerk perk) {
    var state = states.get(id);
    return state != null && state.has(perk);
  }
}
