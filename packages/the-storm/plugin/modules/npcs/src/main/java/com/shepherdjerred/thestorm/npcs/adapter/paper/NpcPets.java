package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.npcs.app.NpcCatalog;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcAppearance.Pet;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import com.shepherdjerred.thestorm.npcs.domain.schedule.TimeOfDay;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Cat;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Sittable;
import org.bukkit.entity.Tameable;
import org.bukkit.entity.Wolf;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityBreedEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityTameEvent;
import org.bukkit.event.entity.EntityTargetEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.world.EntitiesUnloadEvent;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;

/** Owns the ambient animals associated with loaded story NPCs. Main thread only. */
final class NpcPets implements Listener {
  private static final TimeOfDay DAY_START = TimeOfDay.of(6, 0);
  private static final TimeOfDay DAY_END = TimeOfDay.of(19, 30);
  private static final double HOME_DISTANCE_SQUARED = 2 * 2;
  private static final double FOLLOW_DISTANCE_SQUARED = 3 * 3;
  private static final double REGROUP_DISTANCE_SQUARED = 12 * 12;

  private final NpcCatalog catalog;
  private final NpcWorld world;
  private final NamespacedKey ownerKey;
  private final Map<String, Tameable> animals = new HashMap<>();

  NpcPets(Plugin plugin, NpcCatalog catalog, NpcWorld world) {
    this.catalog = catalog;
    this.world = world;
    this.ownerKey = new NamespacedKey(plugin, "npc_pet_owner");
  }

  void tick() {
    if (!world.ready()) return;
    animals
        .entrySet()
        .removeIf(entry -> {
          if (catalog
              .content()
              .npc(entry.getKey())
              .flatMap(npc -> npc.appearance().pet())
              .isPresent()) {
            return false;
          }
          entry.getValue().remove();
          return true;
        });
    for (var npc : catalog.content().npcs().values()) {
      npc.appearance().pet().ifPresent(kind -> reconcile(npc, kind));
    }
  }

  void shutdown() {
    animals.values().forEach(Entity::remove);
    animals.clear();
  }

  private void reconcile(NpcDefinition npc, Pet kind) {
    var owner =
        world.entity(npc.id()).filter(LivingEntity::isValid).filter(entity -> !entity.isDead());
    if (owner.isEmpty()) {
      remove(npc.id());
      return;
    }
    var feet = owner.get().getLocation();
    var following = kind == Pet.DOG && followingAt(feet.getWorld().getTime());
    var destination = following ? feet : world.homeLocation(npc);
    var animal = animals.get(npc.id());
    if (animal == null || !animal.isValid() || !fits(animal, kind, destination, following)) {
      remove(npc.id());
      spawnPoint(destination).ifPresent(at -> animals.put(npc.id(), spawn(npc.id(), kind, at)));
      return;
    }
    if (animal instanceof Sittable sitting && sitting.isSitting() == following) {
      sitting.setSitting(!following);
    }
    var path = animal.getPathfinder();
    if (following && animal.getLocation().distanceSquared(feet) > FOLLOW_DISTANCE_SQUARED) {
      path.moveTo(owner.get(), 1.1);
    } else if (path.hasPath()) {
      path.stopPathfinding();
    }
  }

  static boolean followingAt(long worldTime) {
    var clock = TimeOfDay.fromWorldTicks(worldTime);
    return clock.compareTo(DAY_START) >= 0 && clock.compareTo(DAY_END) < 0;
  }

  private static boolean fits(Tameable animal, Pet kind, Location destination, boolean following) {
    return (kind == Pet.CAT ? animal instanceof Cat : animal instanceof Wolf)
        && animal.getWorld().equals(destination.getWorld())
        && animal.getLocation().distanceSquared(destination)
            <= (following ? REGROUP_DISTANCE_SQUARED : HOME_DISTANCE_SQUARED);
  }

  private static Optional<Location> spawnPoint(Location origin) {
    // Try the four neighboring floor squares. A pet never loads a chunk or spawns inside a wall.
    for (var offset : new int[][] {{-1, 0}, {1, 0}, {0, -1}, {0, 1}}) {
      var at = origin.clone().add(offset[0], 0, offset[1]);
      if (!at.getWorld().isChunkLoaded(at.getBlockX() >> 4, at.getBlockZ() >> 4)) continue;
      var feet = at.getBlock();
      if (feet.isPassable() && !feet.isLiquid() && feet.getRelative(0, -1, 0).getType().isSolid()) {
        return Optional.of(at);
      }
    }
    return Optional.empty();
  }

  private Tameable spawn(String owner, Pet kind, Location at) {
    return switch (kind) {
      case CAT ->
          at.getWorld()
              .spawn(
                  at,
                  Cat.class,
                  cat -> {
                    prepare(cat, owner);
                    cat.setSitting(true);
                  });
      case DOG ->
          at.getWorld()
              .spawn(
                  at,
                  Wolf.class,
                  dog -> {
                    prepare(dog, owner);
                    dog.setSitting(!followingAt(at.getWorld().getTime()));
                  });
    };
  }

  private void prepare(Tameable animal, String owner) {
    animal.getPersistentDataContainer().set(ownerKey, PersistentDataType.STRING, owner);
    animal.addScoreboardTag("storm_scripted_npc");
    animal.setPersistent(false);
    animal.setPersistenceRequired(true);
    animal.setInvulnerable(true);
    animal.setCollidable(false);
    animal.setCanPickupItems(false);
    animal.setBreed(false);
    animal.setTamed(true);
  }

  private void remove(String owner) {
    var animal = animals.remove(owner);
    if (animal != null) animal.remove();
  }

  private boolean isPet(Entity entity) {
    return entity.getPersistentDataContainer().has(ownerKey, PersistentDataType.STRING);
  }

  @EventHandler
  void onInteraction(PlayerInteractEntityEvent event) {
    if (isPet(event.getRightClicked())) event.setCancelled(true);
  }

  @EventHandler
  void onTame(EntityTameEvent event) {
    if (isPet(event.getEntity())) event.setCancelled(true);
  }

  @EventHandler
  void onBreed(EntityBreedEvent event) {
    if (isPet(event.getMother()) || isPet(event.getFather())) event.setCancelled(true);
  }

  @EventHandler
  void onTarget(EntityTargetEvent event) {
    var target = event.getTarget();
    if (target != null && (isPet(event.getEntity()) || isPet(target))) event.setCancelled(true);
  }

  @EventHandler
  void onDamage(EntityDamageEvent event) {
    if (isPet(event.getEntity())
        || (event instanceof EntityDamageByEntityEvent attack && isPet(attack.getDamager()))) {
      event.setCancelled(true);
    }
  }

  @EventHandler
  void onDeath(EntityDeathEvent event) {
    if (isPet(event.getEntity())) {
      event.getDrops().clear();
      event.setDroppedExp(0);
    }
  }

  @EventHandler
  void onUnload(EntitiesUnloadEvent event) {
    for (var entity : event.getEntities()) {
      var owner = entity.getPersistentDataContainer().get(ownerKey, PersistentDataType.STRING);
      if (owner != null) {
        animals.remove(owner, entity);
        entity.remove();
      }
    }
  }
}
