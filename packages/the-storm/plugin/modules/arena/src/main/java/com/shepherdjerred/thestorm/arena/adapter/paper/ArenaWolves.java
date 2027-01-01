package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.game.ArenaGame;
import com.shepherdjerred.thestorm.arena.domain.game.Phase;
import com.shepherdjerred.thestorm.arena.domain.kit.ClassBook;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Wolf;
import org.bukkit.event.entity.CreatureSpawnEvent.SpawnReason;

/** Tracks allied arena wolves (class packs and temporary Spirit Hounds) for one arena. */
final class ArenaWolves {

  private static final double CLASS_BITE_DAMAGE = 5.0;
  private static final double BITE_GROWTH_PER_WAVE = 0.025;

  private final World world;
  private final Keys keys;
  private final String arenaId;
  private final Map<UUID, List<Wolf>> packs = new HashMap<>();
  private final Set<Wolf> temporary = new HashSet<>();

  ArenaWolves(World world, Keys keys, String arenaId) {
    this.world = world;
    this.keys = keys;
    this.arenaId = arenaId;
  }

  boolean owns(Entity entity) {
    return packs.values().stream().anyMatch(pack -> pack.contains(entity));
  }

  int aliveCount() {
    return (int) packs.values().stream().flatMap(List::stream).filter(ArenaWolves::alive).count();
  }

  void spawnPack(Player owner, int count) {
    var pack = packs.computeIfAbsent(owner.getUniqueId(), _ -> new ArrayList<>());
    for (var i = 0; i < count; i++) {
      pack.add(spawnOne(owner, Places.at(owner)));
    }
  }

  /** Replaces dead class wolves at the next wave, keeping surviving wolves and their health. */
  void waveStarted(ArenaGame previous, ArenaGame game, ClassBook classes, Server server) {
    if (!(previous.phase() instanceof Phase.Intermission)
        || !(game.phase() instanceof Phase.Fighting(var wave, _, _, _))) return;
    for (var fighter : game.fighters()) {
      var player = server.getPlayer(fighter.id());
      var count = classes.require(fighter.kit()).wolves();
      if (player != null && count > 0) readyForWave(player, count, wave);
    }
  }

  private void readyForWave(Player owner, int count, int wave) {
    var pack = packs.computeIfAbsent(owner.getUniqueId(), _ -> new ArrayList<>());
    pack.removeIf(wolf -> !alive(wolf) && !temporary.contains(wolf));
    var present = (int) pack.stream().filter(wolf -> !temporary.contains(wolf)).count();
    spawnPack(owner, count - present);
    var damage = CLASS_BITE_DAMAGE * (1 + BITE_GROWTH_PER_WAVE * (wave - 1));
    pack.stream()
        .filter(wolf -> !temporary.contains(wolf))
        .forEach(wolf ->
            Objects.requireNonNull(wolf.getAttribute(Attribute.ATTACK_DAMAGE))
                .setBaseValue(damage));
  }

  /** Give tamed wolves a target even when their owner has yet to attack or be hit. */
  void hunt(List<LivingEntity> enemies) {
    for (var pack : packs.values()) {
      for (var wolf : pack) {
        if (!alive(wolf) || wolf.isSitting()) continue;
        var here = wolf.getLocation();
        var prey =
            enemies.stream()
                .min(Comparator.comparingDouble(enemy -> here.distanceSquared(enemy.getLocation())))
                .orElse(null);
        if (!Objects.equals(prey, wolf.getTarget())) wolf.setTarget(prey);
        if (prey != null
            && here.distanceSquared(prey.getLocation()) > 16
            && !wolf.getPathfinder().hasPath()) {
          wolf.getPathfinder().moveTo(prey, 1.2);
        }
      }
    }
  }

  private static boolean alive(Wolf wolf) {
    return wolf.isValid() && !wolf.isDead();
  }

  Wolf spawnTemporary(Player owner, Location at) {
    var wolf = spawnOne(owner, at);
    packs.computeIfAbsent(owner.getUniqueId(), _ -> new ArrayList<>()).add(wolf);
    temporary.add(wolf);
    return wolf;
  }

  void removeOne(Wolf wolf) {
    temporary.remove(wolf);
    packs.values().forEach(pack -> pack.remove(wolf));
    if (wolf.isValid()) {
      wolf.remove();
    }
  }

  void removeOwner(UUID owner) {
    var pack = packs.remove(owner);
    if (pack != null) {
      temporary.removeAll(pack);
      pack.forEach(Entity::remove);
    }
  }

  void clear() {
    packs.values().forEach(pack -> pack.forEach(Entity::remove));
    packs.clear();
    temporary.clear();
  }

  private Wolf spawnOne(Player owner, Location at) {
    return world.spawn(
        at,
        Wolf.class,
        wolf -> {
          wolf.setTamed(true);
          wolf.setOwner(owner);
          wolf.setPersistent(false);
          keys.tag(wolf, arenaId);
        },
        SpawnReason.CUSTOM);
  }
}
