package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.npcs.domain.geo.ChunkKey;
import com.shepherdjerred.thestorm.npcs.domain.movement.Observation.Travel;
import com.shepherdjerred.thestorm.npcs.domain.npc.Mount;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcPose;
import com.shepherdjerred.thestorm.npcs.domain.reconcile.Reconciler.Spawned;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.stream.Stream;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mannequin;
import org.bukkit.persistence.PersistentDataType;

/** Fake bodies for controller tests. Citizens itself is verified on the real Paper server. */
final class TestBodies implements NpcBodies {
  private static final double STANDING_EYE_HEIGHT = 1.62;
  private static final double MOUNTED_ARRIVE_HORIZONTAL = 0.9;
  private static final double MOUNTED_ARRIVE_VERTICAL = 1.0;
  private static final double FOOT_ARRIVE_DISTANCE = 0.2;

  private final Server server;
  private final NpcKeys keys;
  private final Mannequins mannequins;
  private final Map<UUID, String> mountOwners = new HashMap<>();
  private final Map<String, Entity> mountsByOwner = new HashMap<>();
  final List<String> remounted = new java.util.ArrayList<>();

  TestBodies(Server server, NpcKeys keys) {
    this.server = server;
    this.keys = keys;
    mannequins = new Mannequins(server, keys);
  }

  /** Registers a test mount entity for {@code npcId}. */
  void registerMount(String npcId, Entity mount) {
    cleanupMount(npcId);
    mountOwners.put(mount.getUniqueId(), npcId);
    mountsByOwner.put(npcId, mount);
  }

  @Override
  public void start(Runnable reconcile, Consumer<LivingEntity> rebind) {
    reconcile.run();
  }

  @Override
  public boolean ready() {
    return true;
  }

  @Override
  public List<LivingEntity> all() {
    return server.getWorlds().stream()
        .flatMap(world -> world.getEntitiesByClass(Mannequin.class).stream())
        .filter(entity -> read(entity).isPresent())
        .map(LivingEntity.class::cast)
        .toList();
  }

  @Override
  public Set<ChunkKey> occupiedChunks(Set<String> active) {
    var riders =
        all().stream()
            .filter(body -> read(body).map(Spawned::npc).filter(active::contains).isPresent());
    var mounts =
        mountsByOwner.entrySet().stream()
            .filter(entry -> active.contains(entry.getKey()))
            .map(Map.Entry::getValue);
    return HeldChunks.occupiedBy(Stream.concat(riders, mounts));
  }

  @Override
  public LivingEntity spawn(NpcDefinition definition, Location home) {
    return mannequins.spawn(definition);
  }

  @Override
  public Optional<String> placementProblem(Location at, Mount mount) {
    // MockBukkit has block materials but no terrain collision shape implementation.
    return at.getBlock().getType().isAir()
        ? Optional.empty()
        : Optional.of("body clearance is blocked");
  }

  @Override
  public LivingEntity dress(LivingEntity entity, NpcDefinition definition) {
    mannequins.dress((Mannequin) entity, definition);
    return entity;
  }

  @Override
  public Optional<Spawned> read(Entity entity) {
    return mannequins.read(entity);
  }

  @Override
  public Optional<String> riderOf(Entity entity) {
    return Optional.ofNullable(mountOwners.get(entity.getUniqueId()));
  }

  @Override
  public boolean mounted(LivingEntity entity) {
    return mountedVehicle(entity).isPresent();
  }

  @Override
  public boolean pauseRemount(LivingEntity entity) {
    return true;
  }

  @Override
  public void remount(LivingEntity entity, NpcDefinition definition) {
    remounted.add(definition.id());
  }

  @Override
  public void cleanupMount(String npcId) {
    var mount = mountsByOwner.remove(npcId);
    if (mount != null) {
      mountOwners.remove(mount.getUniqueId());
      if (mount.isValid()) {
        mount.remove();
      }
    }
  }

  @Override
  public Optional<String> savedHome(LivingEntity entity) {
    return mannequins.savedHome((Mannequin) entity);
  }

  @Override
  public void track(LivingEntity entity, NpcDefinition definition) {
    entity
        .getPersistentDataContainer()
        .set(keys.home(), PersistentDataType.STRING, definition.home().toString());
  }

  @Override
  public void remove(LivingEntity entity) {
    read(entity).ifPresent(spawned -> cleanupMount(spawned.npc()));
    entity.remove();
  }

  @Override
  public void suspend(LivingEntity entity) {
    remove(entity);
  }

  @Override
  public void navigate(LivingEntity entity, Location destination, boolean authored, Mount mount) {
    teleport(entity, destination);
  }

  @Override
  public Travel travel(LivingEntity entity, boolean planning) {
    return Travel.STOPPED;
  }

  @Override
  public void stop(LivingEntity entity) {}

  @Override
  public boolean teleport(LivingEntity entity, Location destination) {
    var vehicle = mountedVehicle(entity);
    if (vehicle.isEmpty()) {
      return entity.teleport(destination);
    }
    var mount = vehicle.get();
    entity.leaveVehicle();
    if (!mount.teleport(destination) || !entity.teleport(destination)) {
      return false;
    }
    mount.addPassenger(entity);
    return true;
  }

  @Override
  public Location feet(LivingEntity entity) {
    return mountedVehicle(entity).map(Entity::getLocation).orElseGet(entity::getLocation);
  }

  @Override
  public boolean hasArrived(LivingEntity entity, Location destination) {
    var at = feet(entity);
    if (!at.getWorld().equals(destination.getWorld())) {
      return false;
    }
    var dx = at.getX() - destination.getX();
    var dy = Math.abs(at.getY() - destination.getY());
    var dz = at.getZ() - destination.getZ();
    if (mountedVehicle(entity).isPresent()) {
      return dx * dx + dz * dz <= MOUNTED_ARRIVE_HORIZONTAL * MOUNTED_ARRIVE_HORIZONTAL
          && dy <= MOUNTED_ARRIVE_VERTICAL;
    }
    return dx * dx + dy * dy + dz * dz <= FOOT_ARRIVE_DISTANCE * FOOT_ARRIVE_DISTANCE;
  }

  @Override
  public void face(LivingEntity entity, Location destination) {
    var at = entity.getLocation();
    // MockBukkit cannot size a Mannequin's eyes, so use a standing player's eye height.
    var eyes = at.toVector().add(new org.bukkit.util.Vector(0, STANDING_EYE_HEIGHT, 0));
    at.setDirection(destination.toVector().subtract(eyes));
    entity.setRotation(at.getYaw(), at.getPitch());
  }

  @Override
  public void pose(LivingEntity entity, NpcPose pose) {
    Mannequins.pose((Mannequin) entity, pose);
  }

  @Override
  public void removeLegacy(List<Entity> entities) {}

  private Optional<Entity> mountedVehicle(LivingEntity entity) {
    var vehicle = entity.getVehicle();
    if (vehicle == null || !vehicle.isValid() || riderOf(vehicle).isEmpty()) {
      return Optional.empty();
    }
    if (vehicle instanceof LivingEntity living && living.isDead()) {
      return Optional.empty();
    }
    return Optional.of(vehicle);
  }
}
