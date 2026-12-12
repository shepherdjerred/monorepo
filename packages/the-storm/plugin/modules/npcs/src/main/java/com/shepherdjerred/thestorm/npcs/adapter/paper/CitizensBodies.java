package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.npcs.domain.config.NpcsConfig;
import com.shepherdjerred.thestorm.npcs.domain.geo.ChunkKey;
import com.shepherdjerred.thestorm.npcs.domain.movement.Observation.Travel;
import com.shepherdjerred.thestorm.npcs.domain.npc.Mount;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcPose;
import com.shepherdjerred.thestorm.npcs.domain.npc.Skin;
import com.shepherdjerred.thestorm.npcs.domain.reconcile.Reconciler.Spawned;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.Consumer;
import net.citizensnpcs.api.CitizensAPI;
import net.citizensnpcs.api.ai.event.CancelReason;
import net.citizensnpcs.api.ai.event.NavigationCancelEvent;
import net.citizensnpcs.api.event.CitizensEnableEvent;
import net.citizensnpcs.api.event.DespawnReason;
import net.citizensnpcs.api.event.NPCDespawnEvent;
import net.citizensnpcs.api.event.NPCSpawnEvent;
import net.citizensnpcs.api.event.NPCTeleportEvent;
import net.citizensnpcs.api.event.SpawnReason;
import net.citizensnpcs.api.npc.NPC;
import net.citizensnpcs.api.npc.NPCRegistry;
import net.citizensnpcs.api.trait.trait.MobType;
import net.citizensnpcs.npc.skin.SkinnableEntity.PlayerSkinModelType;
import net.citizensnpcs.trait.HorseModifiers;
import net.citizensnpcs.trait.MountTrait;
import net.citizensnpcs.trait.SkinTrait;
import net.citizensnpcs.trait.SleepTrait;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.FluidCollisionMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Horse;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mannequin;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;
import org.jspecify.annotations.Nullable;

/** Uses upstream Citizens APIs without copying its implementation. Owns only tagged Storm NPCs. */
public final class CitizensBodies implements NpcBodies, Listener {
  private static final String OWNER = "thestorm-scripted-id";
  private static final String MOUNT_OWNER = "thestorm-mount-owner";
  private static final String MOUNT_TYPE = "thestorm-mount-type";
  private static final String FINGERPRINT = "thestorm-fingerprint";
  private static final String HOME = "thestorm-home";
  private static final String COMPLETED_FOOT_PATH = "thestorm-completed-foot-path";
  private static final double FOOT_DISTANCE_MARGIN = 0.15;
  private static final double HORSE_DISTANCE_MARGIN = 0.6;
  private static final double MOUNTED_ARRIVE_HORIZONTAL = 0.9;
  private static final double MOUNTED_ARRIVE_VERTICAL = 1.0;
  private static final double FOOT_ARRIVE_DISTANCE = 0.2;
  private static final double COMPLETED_FOOT_HORIZONTAL = 1.5;
  private static final double COMPLETED_FOOT_VERTICAL = 0.5;
  private static final double MAX_AUTHORED_RANGE = 192;

  private final Scheduler scheduler;
  private final Server server;
  private final ComponentLogger logger;
  private final NpcKeys keys;
  private final NpcsConfig config;
  private @Nullable NPCRegistry registry;
  private @Nullable Runnable reconcile;
  private @Nullable Consumer<LivingEntity> rebind;
  private @Nullable LivingEntity relocatingRider;

  public CitizensBodies(Plugin plugin, Scheduler scheduler, NpcKeys keys, NpcsConfig config) {
    this.scheduler = scheduler;
    this.server = plugin.getServer();
    this.logger = plugin.getComponentLogger();
    this.keys = keys;
    this.config = config;
    server.getPluginManager().registerEvents(this, plugin);
  }

  @Override
  public void start(Runnable action, Consumer<LivingEntity> onChunkLoad) {
    reconcile = action;
    rebind = onChunkLoad;
    reconcileIfReady();
  }

  @EventHandler
  public void onCitizensReady(CitizensEnableEvent event) {
    reconcileIfReady();
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onSpawn(NPCSpawnEvent event) {
    var npc = event.getNPC();
    var id = stormId(npc);
    if (id != null) {
      logger.debug("Story NPC {} spawned: {} at {}", id, event.getReason(), event.getLocation());
    }
    String mountOwner = npc.data().get(MOUNT_OWNER);
    var spawnedBody = npc.getEntity();
    if (mountOwner != null && spawnedBody != null) {
      tagMount(spawnedBody, mountOwner);
    }
    if (event.getReason() == SpawnReason.CHUNK_LOAD && npc.data().has(OWNER)) {
      rebindAfterSpawn(npc);
    }
  }

  private void rebindAfterSpawn(NPC npc) {
    var callback = rebind;
    if (callback == null || !(npc.getEntity() instanceof LivingEntity body)) return;
    var id = npc.getUniqueId();
    var entityId = body.getEntityId();
    // Citizens creates the body during Paper's EntitiesLoadEvent, after its entity list was built.
    scheduler.runOnMainThread(() -> {
      var currentRegistry = registry;
      var current = currentRegistry == null ? null : currentRegistry.getByUniqueId(id);
      if (current != null
          && current.isSpawned()
          && current.getEntity() instanceof LivingEntity restored
          && restored.getEntityId() == entityId
          && restored.isValid()
          && !restored.isDead()) {
        callback.accept(restored);
      }
    });
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDespawn(NPCDespawnEvent event) {
    var npc = event.getNPC();
    var id = stormId(npc);
    if (id == null) return;
    var reason = event.getReason();
    if (reason == DespawnReason.CHUNK_UNLOAD || reason == DespawnReason.WORLD_UNLOAD) {
      logger.info("Story NPC {} despawned: {} at {}", id, reason, npc.getStoredLocation());
    } else {
      logger.debug("Story NPC {} despawned: {} at {}", id, reason, npc.getStoredLocation());
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onTeleport(NPCTeleportEvent event) {
    var id = stormId(event.getNPC());
    if (id != null) {
      logger.debug("Story NPC {} teleported from {} to {}", id, event.getFrom(), event.getTo());
    }
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onNavigationCancelled(NavigationCancelEvent event) {
    var navigator = event.getNavigator();
    var id = stormId(navigator.getNPC());
    var reason = event.getCancelReason();
    if (id != null && reason != CancelReason.PLUGIN && reason != CancelReason.REPLACE) {
      logger.debug(
          "Story NPC {} navigation cancelled: {} to {}",
          id,
          reason,
          navigator.getTargetAsLocation());
    }
  }

  private static @Nullable String stormId(NPC npc) {
    String owner = npc.data().get(OWNER);
    return owner != null ? owner : npc.data().get(MOUNT_OWNER);
  }

  private void reconcileIfReady() {
    if (!CitizensAPI.hasImplementation()) return;
    registry = CitizensAPI.getNPCRegistry();
    var action = reconcile;
    if (action != null) action.run();
  }

  @Override
  public boolean ready() {
    return registry != null;
  }

  private NPCRegistry registry() {
    if (registry == null) throw new IllegalStateException("Citizens registry is not ready");
    return registry;
  }

  @Override
  public List<LivingEntity> all() {
    var result = new ArrayList<LivingEntity>();
    for (var npc : registry()) {
      if (npc.data().has(OWNER) && npc.isSpawned()) {
        result.add(body(npc));
      }
    }
    return List.copyOf(result);
  }

  @Override
  public Set<ChunkKey> occupiedChunks(Set<String> active) {
    var result = new ArrayList<Entity>();
    for (var npc : registry()) {
      var owner = stormId(npc);
      if (owner != null && active.contains(owner) && npc.isSpawned()) {
        var entity = npc.getEntity();
        if (entity != null) result.add(entity);
      }
    }
    return HeldChunks.occupiedBy(result.stream());
  }

  @Override
  public LivingEntity spawn(NpcDefinition definition, Location home) {
    var npc =
        owned(definition.id())
            .orElseGet(() -> registry().createNPC(EntityType.PLAYER, definition.nameplateName()));
    npc.data().setPersistent(OWNER, definition.id());
    configure(npc, definition);
    if (!npc.isSpawned() && !npc.spawn(home)) {
      throw new IllegalStateException("Citizens could not spawn " + definition.id());
    }
    return dress(body(npc), definition);
  }

  private Optional<NPC> owned(String id) {
    for (var npc : registry()) {
      if (id.equals(npc.data().get(OWNER))) return Optional.of(npc);
    }
    return Optional.empty();
  }

  private Optional<NPC> mountOwned(String id) {
    for (var npc : registry()) {
      if (id.equals(npc.data().get(MOUNT_OWNER))) return Optional.of(npc);
    }
    return Optional.empty();
  }

  private void configure(NPC npc, NpcDefinition definition) {
    npc.setName(definition.nameplateName());
    npc.setProtected(false);
    npc.data().setPersistent(NPC.Metadata.REMOVE_FROM_PLAYERLIST, true);
    npc.data().setPersistent(NPC.Metadata.REMOVE_FROM_TABLIST, true);
    npc.data().setPersistent(NPC.Metadata.SILENT, true);
    disableNavigationTeleports(npc);
    npc.getNavigator()
        .getDefaultParameters()
        .speedModifier((float) (config.movement().speed() / 0.2))
        .range((float) config.navigator().followRange())
        .distanceMargin(FOOT_DISTANCE_MARGIN)
        .stationaryTicks(config.movement().stuckTicks());
    applySkin(npc, definition.skin());
  }

  private static void applySkin(NPC npc, Skin skin) {
    var trait = npc.getOrAddTrait(SkinTrait.class);
    trait.setFetchDefaultSkin(false);
    trait.setShouldUpdateSkins(false);
    switch (skin) {
      case Skin.Signed(var id, var value, var signature) ->
          trait.setSkinPersistent(id, signature, value);
      case Skin.Vanilla(var model, var name) ->
          trait.setSkinPatch(
              PlayerSkinModelType.valueOf(model.name()),
              NamespacedKey.minecraft("entity/player/" + model.id() + "/" + name),
              null,
              null);
      case Skin.Default() -> trait.clearTexture();
    }
  }

  @Override
  public LivingEntity dress(LivingEntity previous, NpcDefinition definition) {
    var npc = require(previous);
    var health = previous.getHealth();
    configure(npc, definition);
    // Citizens can respawn a player NPC to change the name in its game profile.
    var entity = body(npc);
    if (entity.getEntityId() != previous.getEntityId()) {
      entity.setHealth(health);
    }
    applyAppearance(entity, definition);
    pose(entity, definition.pose());
    syncMount(npc, definition, feet(entity));
    npc.data().setPersistent(FINGERPRINT, definition.fingerprint());
    return entity;
  }

  private void applyAppearance(LivingEntity entity, NpcDefinition definition) {
    entity.getPersistentDataContainer().set(keys.npc(), PersistentDataType.STRING, definition.id());
    entity.customName(Component.text(definition.nameplateName(), NamedTextColor.WHITE));
    entity.setCustomNameVisible(true);
    var equipment = entity.getEquipment();
    if (equipment == null) throw new IllegalStateException("NPC lacks equipment");
    NpcEquipment.apply(equipment, definition);
    entity.addScoreboardTag("storm_scripted_npc");
    entity.addScoreboardTag("thestorm_npc_" + definition.id());
  }

  private void syncMount(NPC riderNpc, NpcDefinition definition, Location at) {
    switch (definition.mount()) {
      case Mount.None() -> {
        clearMountTrait(riderNpc);
        cleanupMount(definition.id());
      }
      case Mount.Horse horse -> {
        var mountNpc = prepareMount(definition.id(), EntityType.HORSE);
        configureHorse(mountNpc, horse);
        spawnAndMount(definition.id(), riderNpc, mountNpc, at);
        // Horses take hits like their riders; boats stay protected.
        var horseEntity = mountNpc.getEntity();
        if (horseEntity != null) {
          horseEntity.setInvulnerable(false);
        }
      }
      case Mount.Boat boat -> {
        var mountNpc = prepareMount(definition.id(), boatType(boat.wood()));
        configureBoat(mountNpc);
        spawnAndMount(definition.id(), riderNpc, mountNpc, at);
      }
    }
  }

  private static void clearMountTrait(NPC riderNpc) {
    if (!riderNpc.hasTrait(MountTrait.class)) {
      return;
    }
    var mountTrait = riderNpc.getOrAddTrait(MountTrait.class);
    mountTrait.unmount();
    mountTrait.setMountedOn(null);
  }

  private NPC prepareMount(String npcId, EntityType type) {
    NPC kept = null;
    var toDestroy = new ArrayList<NPC>();
    for (var candidate : registry()) {
      if (!npcId.equals(candidate.data().get(MOUNT_OWNER))) {
        continue;
      }
      if (kept == null && matchesMountType(candidate, type)) {
        kept = candidate;
      } else {
        toDestroy.add(candidate);
      }
    }
    toDestroy.forEach(NPC::destroy);
    if (kept != null) {
      return kept;
    }
    var created = registry().createNPC(type, "");
    // Citizens' boat controller picks the wood from MobType, which createNPC leaves unset.
    created.getOrAddTrait(MobType.class).setType(type);
    created.data().setPersistent(MOUNT_OWNER, npcId);
    created.data().setPersistent(MOUNT_TYPE, type.name());
    return created;
  }

  private static boolean matchesMountType(NPC candidate, EntityType expected) {
    if (!expected.name().equals(candidate.data().get(MOUNT_TYPE))) {
      return false;
    }
    if (!candidate.isSpawned()) {
      return true;
    }
    var entity = candidate.getEntity();
    if (entity == null || !entity.isValid() || entity.getType() != expected) {
      return false;
    }
    return !(entity instanceof LivingEntity living && living.isDead());
  }

  private void configureHorse(NPC horseNpc, Mount.Horse horse) {
    horseNpc.setProtected(false);
    horseNpc.data().setPersistent(NPC.Metadata.NAMEPLATE_VISIBLE, false);
    horseNpc.data().setPersistent(NPC.Metadata.REMOVE_FROM_PLAYERLIST, true);
    horseNpc.data().setPersistent(NPC.Metadata.SILENT, true);
    horseNpc.data().setPersistent(NPC.Metadata.RESPAWN_DELAY, -1);
    disableNavigationTeleports(horseNpc);
    horseNpc
        .getNavigator()
        .getDefaultParameters()
        .speedModifier(1.0f)
        .range((float) config.navigator().followRange())
        .distanceMargin(HORSE_DISTANCE_MARGIN)
        .stationaryTicks(config.movement().stuckTicks());
    var modifiers = horseNpc.getOrAddTrait(HorseModifiers.class);
    modifiers.setTamed(true);
    // A saddle hands vanilla control to the player-shaped rider instead of the horse navigator.
    modifiers.setSaddle(null);
    modifiers.setColor(Horse.Color.valueOf(horse.color().name()));
    modifiers.setStyle(Horse.Style.valueOf(horse.style().name()));
    modifiers.setArmor(horseArmor(horse.armor()));
  }

  private static void configureBoat(NPC boatNpc) {
    boatNpc.setProtected(true);
    boatNpc.data().setPersistent(NPC.Metadata.NAMEPLATE_VISIBLE, false);
    boatNpc.data().setPersistent(NPC.Metadata.SILENT, true);
    boatNpc.data().setPersistent(NPC.Metadata.RESPAWN_DELAY, -1);
  }

  private void spawnAndMount(String riderId, NPC riderNpc, NPC mountNpc, Location home) {
    if (!mountNpc.isSpawned() && !mountNpc.spawn(home)) {
      throw new IllegalStateException("Citizens could not spawn mount for " + riderId);
    }
    var mountEntity = mountNpc.getEntity();
    if (mountEntity != null) {
      tagMount(mountEntity, riderId);
    }
    var mountTrait = riderNpc.getOrAddTrait(MountTrait.class);
    mountTrait.setMountedOn(mountNpc.getUniqueId());
    mountTrait.checkMounted();
    var riderEntity = riderNpc.getEntity();
    if (mountEntity != null
        && mountEntity.isValid()
        && riderEntity != null
        && riderEntity.getVehicle() == null) {
      mountEntity.addPassenger(riderEntity);
    }
  }

  private void tagMount(Entity mountEntity, String riderId) {
    // Protection and spells recognize the mount's current Bukkit body as part of the story NPC.
    mountEntity.addScoreboardTag("storm_scripted_npc");
    mountEntity.getPersistentDataContainer().set(keys.mount(), PersistentDataType.STRING, riderId);
  }

  private static @Nullable ItemStack horseArmor(Mount.Horse.Armor armor) {
    return switch (armor) {
      case NONE -> null;
      case LEATHER -> new ItemStack(Material.LEATHER_HORSE_ARMOR);
      case IRON -> new ItemStack(Material.IRON_HORSE_ARMOR);
      case GOLD -> new ItemStack(Material.GOLDEN_HORSE_ARMOR);
      case DIAMOND -> new ItemStack(Material.DIAMOND_HORSE_ARMOR);
    };
  }

  private static EntityType boatType(Mount.Boat.Wood wood) {
    return switch (wood) {
      case OAK -> EntityType.OAK_BOAT;
      case SPRUCE -> EntityType.SPRUCE_BOAT;
      case BIRCH -> EntityType.BIRCH_BOAT;
      case JUNGLE -> EntityType.JUNGLE_BOAT;
      case ACACIA -> EntityType.ACACIA_BOAT;
      case DARK_OAK -> EntityType.DARK_OAK_BOAT;
      case MANGROVE -> EntityType.MANGROVE_BOAT;
      case CHERRY -> EntityType.CHERRY_BOAT;
      case PALE_OAK -> EntityType.PALE_OAK_BOAT;
      case BAMBOO -> EntityType.BAMBOO_RAFT;
    };
  }

  @Override
  public Optional<Spawned> read(Entity entity) {
    if (!ready()) return Optional.empty();
    var npc = registry().getNPC(entity);
    if (npc == null || !npc.data().has(OWNER)) return Optional.empty();
    return Optional.of(
        new Spawned(entity.getUniqueId(), npc.data().get(OWNER), npc.data().get(FINGERPRINT, "")));
  }

  @Override
  public Optional<String> riderOf(Entity entity) {
    // Read from the entity: Citizens no longer resolves a mount that is mid-death.
    return Optional.ofNullable(
        entity.getPersistentDataContainer().get(keys.mount(), PersistentDataType.STRING));
  }

  @Override
  public boolean mounted(LivingEntity entity) {
    return mountedVehicle(entity).isPresent();
  }

  @Override
  public boolean pauseRemount(LivingEntity entity) {
    if (entity.equals(relocatingRider)) {
      return false;
    }
    var rider = require(entity);
    if (rider.hasTrait(MountTrait.class)) {
      rider.getOrAddTrait(MountTrait.class).setMountedOn(null);
    }
    return true;
  }

  @Override
  public void remount(LivingEntity entity, NpcDefinition definition) {
    syncMount(require(entity), definition, entity.getLocation());
  }

  @Override
  public void cleanupMount(String npcId) {
    if (!ready()) return;
    var toDestroy = new ArrayList<NPC>();
    for (var npc : registry()) {
      if (npcId.equals(npc.data().get(MOUNT_OWNER))) {
        toDestroy.add(npc);
      }
    }
    toDestroy.forEach(NPC::destroy);
  }

  @Override
  public Optional<String> savedHome(LivingEntity entity) {
    return Optional.ofNullable(require(entity).data().get(HOME));
  }

  @Override
  public void track(LivingEntity entity, NpcDefinition definition) {
    var data = require(entity).data();
    data.setPersistent(HOME, definition.home().toString());
    data.setPersistent(NPC.Metadata.RESPAWN_DELAY, -1);
    if (definition.mount() instanceof Mount.Horse) {
      mountOwned(definition.id()).ifPresent(CitizensBodies::clearHorseSaddle);
    }
    // The Citizens definition stamp outlives the Bukkit body and its equipment and tags.
    var marker = entity.getPersistentDataContainer().get(keys.npc(), PersistentDataType.STRING);
    if (!definition.id().equals(marker)) {
      applyAppearance(entity, definition);
    }
  }

  /** Clears saved and physical saddles on companions admitted from earlier Citizens saves. */
  static void clearHorseSaddle(NPC npc) {
    npc.getOrAddTrait(HorseModifiers.class).setSaddle(null);
    if (npc.getEntity() instanceof Horse horse) {
      var inventory = horse.getInventory();
      if (inventory.getSaddle() != null) {
        inventory.setSaddle(null);
      }
    }
  }

  @Override
  public void remove(LivingEntity entity) {
    var rider = require(entity);
    String id = rider.data().get(OWNER);
    if (id != null) {
      cleanupMount(id);
    }
    rider.destroy();
  }

  @Override
  @Override
  public void suspend(LivingEntity entity) {
    var rider = require(entity);
    String id = rider.data().get(OWNER);
    if (id != null) {
      mountOwned(id).filter(NPC::isSpawned).ifPresent(CitizensBodies::despawn);
    }
    despawn(rider);
  }

  private static void despawn(NPC npc) {
    if (!npc.despawn(DespawnReason.PLUGIN)) {
      throw new IllegalStateException("Citizens could not suspend " + npc.getName());
    }
  }

  @Override
  public void navigate(LivingEntity entity, Location destination, boolean authored, Mount mount) {
    var targetNpc = navigatorNpc(entity);
    var navigator = targetNpc.getNavigator();
    if (navigator.isNavigating() && sameDestination(navigator.getTargetAsLocation(), destination)) {
      return;
    }
    disableNavigationTeleports(targetNpc);
    var onFoot = Objects.equals(targetNpc.getEntity(), entity);
    if (onFoot) {
      targetNpc.data().remove(COMPLETED_FOOT_PATH);
      targetNpc.getOrAddTrait(SleepTrait.class).setSleeping(null);
    }
    var feet = feet(entity);
    if (authored && NpcPlacement.clearFinalStep(feet, destination, mount)) {
      navigator.setStraightLineTarget(destination);
    } else {
      var defaults = navigator.getDefaultParameters();
      var previousRange = defaults.range();
      var configuredRange = config.navigator().followRange();
      var routeRange =
          authored ? authoredRange(configuredRange, feet.distance(destination)) : configuredRange;
      // Citizens copies defaults before creating the route. Keep the wider range local to this
      // trip.
      defaults.range((float) routeRange);
      try {
        navigator.setTarget(destination);
      } finally {
        defaults.range(previousRange);
      }
    }
    if (onFoot && navigator.isNavigating()) {
      navigator
          .getLocalParameters()
          .addSingleUseCallback(
              reason -> {
                if (reason == null) targetNpc.data().set(COMPLETED_FOOT_PATH, destination);
              });
    }
  }

  static double authoredRange(double configuredRange, double distance) {
    return Math.clamp(
        Math.ceil(distance) + configuredRange / 2, configuredRange, MAX_AUTHORED_RANGE);
  }

  private static void disableNavigationTeleports(NPC npc) {
    npc.data().setPersistent(NPC.Metadata.DISABLE_DEFAULT_STUCK_ACTION, true);
    npc.getNavigator().getDefaultParameters().stuckAction(null).destinationTeleportMargin(-1);
  }

  @Override
  public Travel travel(LivingEntity entity, boolean planning) {
    var navigator = navigatorNpc(entity).getNavigator();
    if (!navigator.isNavigating()) return Travel.STOPPED;
    if (!planning) return Travel.WALKING;
    var strategy = navigator.getPathStrategy();
    var path = strategy == null ? null : strategy.getPath();
    return path == null || !path.iterator().hasNext() ? Travel.PLANNING : Travel.WALKING;
  }

  private NPC navigatorNpc(LivingEntity entity) {
    return mountedCompanion(entity)
        .filter(mount -> mount.getEntity() instanceof Horse)
        .orElseGet(() -> require(entity));
  }

  @Override
  public void stop(LivingEntity entity) {
    var rider = require(entity);
    rider.getNavigator().cancelNavigation();
    rider.data().remove(COMPLETED_FOOT_PATH);
    String id = rider.data().get(OWNER);
    if (id != null) {
      mountOwned(id).ifPresent(mount -> mount.getNavigator().cancelNavigation());
    }
  }

  @Override
  public boolean teleport(LivingEntity entity, Location destination) {
    var vehicle = mountedVehicle(entity);
    if (vehicle.isEmpty()) {
      return entity.teleport(destination);
    }
    var mountEntity = vehicle.get();
    stop(entity);
    var previous = relocatingRider;
    relocatingRider = entity;
    try {
      entity.leaveVehicle();
      if (!mountEntity.teleport(destination) || !entity.teleport(destination)) {
        return false;
      }
      var rider = require(entity);
      rider.getOrAddTrait(MountTrait.class).checkMounted();
      if (entity.getVehicle() == null && mountEntity.isValid()) {
        mountEntity.addPassenger(entity);
      }
      return true;
    } finally {
      relocatingRider = previous;
    }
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
    if (dx * dx + dy * dy + dz * dz <= FOOT_ARRIVE_DISTANCE * FOOT_ARRIVE_DISTANCE) {
      return true;
    }
    if (NpcPlacement.clearFinalStep(at, destination, new Mount.None())) {
      return false;
    }
    return footArrival(at, destination, require(entity).data().get(COMPLETED_FOOT_PATH));
  }

  static boolean footArrival(Location at, Location destination, @Nullable Location completed) {
    var offset = destination.toVector().subtract(at.toVector());
    if (offset.lengthSquared() <= FOOT_ARRIVE_DISTANCE * FOOT_ARRIVE_DISTANCE) {
      return true;
    }
    if (!sameDestination(completed, destination)
        || Math.abs(offset.getY()) > COMPLETED_FOOT_VERTICAL
        || offset.getX() * offset.getX() + offset.getZ() * offset.getZ()
            > COMPLETED_FOOT_HORIZONTAL * COMPLETED_FOOT_HORIZONTAL) {
      return false;
    }
    var start = at.clone().add(0, 0.5, 0);
    return at.getWorld()
            .rayTraceBlocks(start, offset, offset.length(), FluidCollisionMode.NEVER, true)
        == null;
  }

  private static boolean sameDestination(@Nullable Location previous, Location destination) {
    return previous != null
        && previous.getWorld().equals(destination.getWorld())
        && previous.distanceSquared(destination) < 0.0001;
  }

  @Override
  public void face(LivingEntity entity, Location destination) {
    require(entity).faceLocation(destination);
  }

  @Override
  public void pose(LivingEntity entity, NpcPose pose) {
    var npc = require(entity);
    npc.setSneaking(pose == NpcPose.SNEAKING);
    npc.getOrAddTrait(SleepTrait.class)
        .setSleeping(pose == NpcPose.SLEEPING ? entity.getLocation() : null);
  }

  @Override
  public void removeLegacy(List<Entity> entities) {
    for (var entity : entities) {
      var data = entity.getPersistentDataContainer();
      if ((entity instanceof Mannequin && data.has(keys.npc(), PersistentDataType.STRING))
          || data.has(keys.navigator(), PersistentDataType.BYTE)) entity.remove();
    }
  }

  private Optional<Entity> mountedVehicle(LivingEntity entity) {
    return mountedCompanion(entity).map(NPC::getEntity);
  }

  private Optional<NPC> mountedCompanion(LivingEntity entity) {
    var vehicle = entity.getVehicle();
    if (vehicle == null || !vehicle.isValid()) {
      return Optional.empty();
    }
    if (vehicle instanceof LivingEntity living && living.isDead()) {
      return Optional.empty();
    }
    String owner = require(entity).data().get(OWNER);
    return mountOwned(owner).filter(mount -> isCurrentVehicle(mount, vehicle));
  }

  /** Paper may expose the same live vehicle through a wrapper without Citizens metadata. */
  static boolean isCurrentVehicle(NPC companion, Entity vehicle) {
    var body = companion.getEntity();
    return companion.isSpawned() && body != null && body.getEntityId() == vehicle.getEntityId();
  }

  private NPC require(Entity entity) {
    var npc = registry().getNPC(entity);
    if (npc == null || !npc.data().has(OWNER))
      throw new IllegalStateException("not a Storm Citizens NPC");
    return npc;
  }

  private static LivingEntity body(NPC npc) {
    if (!(npc.getEntity() instanceof LivingEntity entity))
      throw new IllegalStateException("Citizens NPC has no living body");
    return entity;
  }
}
