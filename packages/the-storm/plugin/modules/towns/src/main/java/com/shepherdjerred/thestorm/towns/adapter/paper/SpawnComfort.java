package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.region.RegionProfile;
import java.util.Objects;
import java.util.Set;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityExhaustionEvent;
import org.bukkit.event.entity.EntityPotionEffectEvent;
import org.bukkit.event.entity.FoodLevelChangeEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.vehicle.VehicleMoveEvent;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.jspecify.annotations.Nullable;

/**
 * Restored spawn towns keep a player fed and a little quicker: the 2015 and 2016 archive spawn
 * sites, and only those. Food and saturation stay full while they stand there, so the bar does not
 * shake. Speed II and Jump Boost I are applied as infinite, particle-free effects and removed on
 * the way out, leaving a potion the player already had alone.
 *
 * <p>Ownership is tracked on the player's persistent data container rather than inferred from
 * {@code !hasParticles()}, because vanilla {@code MobEffectInstance.update} unconditionally
 * overwrites {@code visible} when a weaker or shorter effect (such as a Spawn Speed I beacon)
 * touches an existing infinite effect. Inferior beacon pulses inside spawn are also cancelled so
 * spawn stays particle-free, and sealed worlds (RWF, Creative) are left untouched. A stronger,
 * shorter effect cast inside spawn (a Speed III potion, the Cloud Step ability's Jump Boost II)
 * parks the infinite effect underneath it, where vanilla would resurface it once the stronger one
 * expires, so leaving spawn drops that parked copy too. Riding out of spawn counts as leaving it.
 */
final class SpawnComfort implements Listener {

  private static final int FULL = 20;
  private static final int SPEED = 1;
  private static final int JUMP = 0;

  static final NamespacedKey SPEED_KEY = new NamespacedKey("thestorm", "spawn_comfort_speed");
  static final NamespacedKey JUMP_KEY = new NamespacedKey("thestorm", "spawn_comfort_jump");

  private final TownsState state;
  private final SealedWorlds sealed;
  private final Set<String> spawnSites;

  SpawnComfort(TownsState state, SealedWorlds sealed, Set<String> spawnSites) {
    this.state = state;
    this.sealed = sealed;
    this.spawnSites = Set.copyOf(spawnSites);
  }

  /** Reconciles any players already online when the module enables. */
  void refreshOnline(Server server) {
    for (var player : server.getOnlinePlayers()) {
      refresh(player, player.getLocation());
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onMove(PlayerMoveEvent event) {
    if (event.hasChangedBlock()) {
      refresh(event.getPlayer(), event.getTo());
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onTeleport(PlayerTeleportEvent event) {
    refresh(event.getPlayer(), event.getTo());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onRespawn(PlayerRespawnEvent event) {
    refresh(event.getPlayer(), event.getRespawnLocation());
  }

  /** A rider sends vehicle moves, not player moves, so riding out of spawn is caught here. */
  @EventHandler(priority = EventPriority.MONITOR)
  void onVehicleMove(VehicleMoveEvent event) {
    var from = event.getFrom();
    var to = event.getTo();
    if (from.getBlockX() == to.getBlockX()
        && from.getBlockY() == to.getBlockY()
        && from.getBlockZ() == to.getBlockZ()
        && Objects.equals(from.getWorld(), to.getWorld())) {
      return;
    }
    for (var passenger : event.getVehicle().getPassengers()) {
      if (passenger instanceof Player player) {
        refresh(player, to);
      }
    }
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onJoin(PlayerJoinEvent event) {
    refresh(event.getPlayer(), event.getPlayer().getLocation());
  }

  /**
   * Keeps Spawn beacons from overwriting {@code visible} on SpawnComfort's infinite effects with
   * weaker or equal pulses.
   */
  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onPotionEffect(EntityPotionEffectEvent event) {
    if (!(event.getEntity() instanceof Player player)
        || !Humans.isHuman(player)
        || event.getCause() != EntityPotionEffectEvent.Cause.BEACON
        || !inside(player.getLocation())) {
      return;
    }
    var incoming = event.getNewEffect();
    var current = event.getOldEffect();
    if (incoming == null || current == null) {
      return;
    }
    if (blocksBeacon(player, event.getModifiedType(), current, incoming)) {
      event.setCancelled(true);
    }
  }

  private static boolean blocksBeacon(
      Player player, PotionEffectType type, PotionEffect current, PotionEffect incoming) {
    if (incoming.getAmplifier() > current.getAmplifier()) {
      return false;
    }
    if (type.equals(PotionEffectType.SPEED)) {
      return owns(player, SPEED_KEY, current, SPEED);
    }
    if (type.equals(PotionEffectType.JUMP_BOOST)) {
      return owns(player, JUMP_KEY, current, JUMP);
    }
    return false;
  }

  /**
   * Sprint, jump and regen spend exhaustion, and exhaustion is what spends saturation. Cancelling
   * it keeps the bar from shaking.
   */
  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onExhaustion(EntityExhaustionEvent event) {
    if (event.getEntity() instanceof Player player
        && Humans.isHuman(player)
        && inside(player.getLocation())) {
      event.setCancelled(true);
      fill(player);
    }
  }

  /** A drop below full is put back, saturation included. Eating while already full is unchanged. */
  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onFood(FoodLevelChangeEvent event) {
    if (event.getEntity() instanceof Player player
        && Humans.isHuman(player)
        && inside(player.getLocation())
        && event.getFoodLevel() < FULL) {
      event.setFoodLevel(FULL);
      fill(player);
    }
  }

  private void refresh(Player player, @Nullable Location at) {
    if (!Humans.isHuman(player) || at == null) {
      return;
    }
    var world = at.getWorld();
    if (world == null || sealed.isSealed(world)) {
      return;
    }
    if (inside(at)) {
      grant(player);
    } else {
      clear(player);
    }
  }

  private void grant(Player player) {
    fill(player);
    apply(player, PotionEffectType.SPEED, SPEED_KEY, SPEED);
    apply(player, PotionEffectType.JUMP_BOOST, JUMP_KEY, JUMP);
  }

  /** Food 20 and saturation 20. Saturation is what keeps a full hunger bar steady. */
  private static void fill(Player player) {
    player.setFoodLevel(FULL);
    player.setSaturation(FULL);
    player.setExhaustion(0);
  }

  private void clear(Player player) {
    remove(player, PotionEffectType.SPEED, SPEED_KEY, SPEED);
    remove(player, PotionEffectType.JUMP_BOOST, JUMP_KEY, JUMP);
  }

  private static void apply(
      Player player, PotionEffectType type, NamespacedKey key, int amplifier) {
    var current = player.getPotionEffect(type);
    if (current == null) {
      grantEffect(player, type, key, amplifier);
      return;
    }
    if (!owns(player, key, current, amplifier)) {
      return;
    }
    mark(player, key);
    if (current.hasParticles() || current.isAmbient() || !current.hasIcon()) {
      player.removePotionEffect(type);
      grantEffect(player, type, key, amplifier);
    }
  }

  private static void grantEffect(
      Player player, PotionEffectType type, NamespacedKey key, int amplifier) {
    player.addPotionEffect(
        new PotionEffect(type, PotionEffect.INFINITE_DURATION, amplifier, false, false, true));
    mark(player, key);
  }

  private static void remove(
      Player player, PotionEffectType type, NamespacedKey key, int amplifier) {
    var current = player.getPotionEffect(type);
    if (current != null && owns(player, key, current, amplifier)) {
      player.removePotionEffect(type);
    } else if (current != null
        && current.getAmplifier() > amplifier
        && player.getPersistentDataContainer().has(key, PersistentDataType.BOOLEAN)) {
      // The owned infinite effect is parked underneath this stronger one; keep only the stronger.
      player.removePotionEffect(type);
      player.addPotionEffect(current);
    }
    unmark(player, key);
  }

  private static void mark(Player player, NamespacedKey key) {
    var data = player.getPersistentDataContainer();
    if (!data.has(key, PersistentDataType.BOOLEAN)) {
      data.set(key, PersistentDataType.BOOLEAN, true);
    }
  }

  private static void unmark(Player player, NamespacedKey key) {
    var data = player.getPersistentDataContainer();
    if (data.has(key, PersistentDataType.BOOLEAN)) {
      data.remove(key);
    }
  }

  /**
   * Whether {@code effect} belongs to this listener: either marked on the player's persistent data
   * container, or matching the legacy infinite non-ambient shape (self-healing players whose {@code
   * show_particles} was mutated by a Spawn beacon before markers existed).
   */
  private static boolean owns(
      Player player, NamespacedKey key, PotionEffect effect, int amplifier) {
    if (!effect.isInfinite() || effect.getAmplifier() != amplifier) {
      return false;
    }
    if (player.getPersistentDataContainer().has(key, PersistentDataType.BOOLEAN)) {
      return true;
    }
    return effect.hasIcon() && !effect.isAmbient();
  }

  private boolean inside(@Nullable Location at) {
    if (at == null) {
      return false;
    }
    var world = at.getWorld();
    if (world == null || sealed.isSealed(world)) {
      return false;
    }
    return state.landAt(world.getName(), at.getBlockX(), at.getBlockY(), at.getBlockZ())
            instanceof Land.HeritageLand heritage
        && spawnSites.contains(heritage.site().id())
        && !(heritage.underlyingLand() instanceof Land.RegionLand(var region)
            && region.profile() == RegionProfile.ARENA);
  }
}
