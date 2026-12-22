package com.shepherdjerred.thestorm.arena.adapter.paper;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Wolf;
import org.bukkit.event.entity.CreatureSpawnEvent.SpawnReason;

/** Tracks allied arena wolves (class packs and temporary Spirit Hounds) for one arena. */
final class ArenaWolves {

  private final World world;
  private final Keys keys;
  private final String arenaId;
  private final Map<UUID, List<Wolf>> packs = new HashMap<>();

  ArenaWolves(World world, Keys keys, String arenaId) {
    this.world = world;
    this.keys = keys;
    this.arenaId = arenaId;
  }

  boolean owns(Entity entity) {
    return packs.values().stream().anyMatch(pack -> pack.contains(entity));
  }

  int aliveCount() {
    return (int)
        packs.values().stream()
            .flatMap(List::stream)
            .filter(w -> w.isValid() && !w.isDead())
            .count();
  }

  void spawnPack(Player owner, int count) {
    var added = new ArrayList<Wolf>();
    for (var i = 0; i < count; i++) {
      added.add(spawnOne(owner, Places.at(owner)));
    }
    packs.merge(
        owner.getUniqueId(),
        added,
        (old, more) -> {
          var all = new ArrayList<>(old);
          all.addAll(more);
          return all;
        });
  }

  Wolf spawnTemporary(Player owner, Location at) {
    var wolf = spawnOne(owner, at);
    packs.computeIfAbsent(owner.getUniqueId(), _ -> new ArrayList<>()).add(wolf);
    return wolf;
  }

  void removeOne(Wolf wolf) {
    packs.values().forEach(pack -> pack.remove(wolf));
    if (wolf.isValid()) {
      wolf.remove();
    }
  }

  void removeOwner(UUID owner) {
    var pack = packs.remove(owner);
    if (pack != null) {
      pack.forEach(Entity::remove);
    }
  }

  void clear() {
    packs.values().forEach(pack -> pack.forEach(Entity::remove));
    packs.clear();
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
