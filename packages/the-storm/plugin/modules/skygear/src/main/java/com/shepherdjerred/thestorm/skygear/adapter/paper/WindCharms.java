package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.skygear.domain.Cell;
import com.shepherdjerred.thestorm.skygear.domain.Footing;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.SkygearCopy;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.Tag;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDamageEvent.DamageCause;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerTeleportEvent.TeleportCause;
import org.bukkit.util.Vector;

/**
 * The Wind Charm: throws its carrier back to solid ground out of the void or a deadly fall. The
 * charm is spent the moment it acts, and given back if it turns out it could not help.
 */
final class WindCharms implements Listener {

  private static final Set<Material> HAZARDS =
      EnumSet.of(
          Material.MAGMA_BLOCK,
          Material.CACTUS,
          Material.CAMPFIRE,
          Material.SOUL_CAMPFIRE,
          Material.FIRE,
          Material.SOUL_FIRE,
          Material.SWEET_BERRY_BUSH,
          Material.WITHER_ROSE,
          Material.POINTED_DRIPSTONE,
          Material.COBWEB);

  private final GearRuntime runtime;
  private final GearItems items;
  private final Travellers travellers;
  private final Map<UUID, Footing> footings = new HashMap<>();
  private final Set<UUID> rescuing = new HashSet<>();

  WindCharms(GearRuntime runtime, GearItems items, Travellers travellers) {
    this.runtime = runtime;
    this.items = items;
    this.travellers = travellers;
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onMove(PlayerMoveEvent event) {
    var player = event.getPlayer();
    if (!event.hasChangedBlock() || !GearRuntime.onGround(player)) {
      return;
    }
    var ground = event.getTo().clone().subtract(0, 0.01, 0).getBlock();
    if (safe(ground)) {
      footings
          .computeIfAbsent(player.getUniqueId(), ignored -> new Footing())
          .stood(ground.getWorld().getName(), GearRuntime.cell(ground));
    }
  }

  /** Solid ground with room to stand on it and nothing that hurts. */
  private static boolean safe(Block ground) {
    var type = ground.getType();
    return type.isSolid()
        && !HAZARDS.contains(type)
        && !Tag.FENCES.isTagged(type)
        && !Tag.WALLS.isTagged(type)
        && clear(ground.getRelative(0, 1, 0))
        && clear(ground.getRelative(0, 2, 0));
  }

  private static boolean clear(Block block) {
    return !block.getType().isSolid()
        && !block.isLiquid()
        && !HAZARDS.contains(block.getType())
        && block.getType() != Material.POWDER_SNOW;
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onDamage(EntityDamageEvent event) {
    if (!(event.getEntity() instanceof Player player)) {
      return;
    }
    var id = player.getUniqueId();
    if (rescuing.contains(id)) {
      event.setCancelled(true);
      return;
    }
    var falling =
        event.getCause() == DamageCause.VOID
            || (event.getCause() == DamageCause.FALL
                && event.getFinalDamage() >= player.getHealth());
    if (!falling
        || !travellers.loaded()
        || travellers.recharge(id).isPositive()
        || !runtime.works(player)) {
      return;
    }
    var slot = items.find(player.getInventory(), GearKind.WIND_CHARM);
    if (slot.isEmpty()) {
      return;
    }
    event.setCancelled(true);
    player.getInventory().setItem(slot.getAsInt(), items.create(GearKind.SPENT_WIND_CHARM, 1));
    var recharge = runtime.config().movement().charm().recharge();
    travellers.charmReadyAt(id, runtime.now().plus(recharge));
    player.setCooldown(GearItems.CHARM_COOLDOWN, GearRuntime.ticks(recharge));
    rescuing.add(id);
    bringBack(player, places(player));
  }

  /** Where to bring {@code player} back to, best first. The world's spawn is the last resort. */
  private List<Cell> places(Player player) {
    var world = player.getWorld();
    var footing = footings.get(player.getUniqueId());
    var places = new ArrayList<>(footing == null ? List.<Cell>of() : footing.in(world.getName()));
    places.add(GearRuntime.cell(world.getSpawnLocation().getBlock()).plus(0, -1, 0));
    return places;
  }

  private void bringBack(Player player, List<Cell> places) {
    var world = player.getWorld();
    var ground = places.getFirst();
    var rest = places.subList(1, places.size());
    var _ =
        world
            .getChunkAtAsync(ground.chunkX(), ground.chunkZ())
            .whenCompleteAsync(
                (_, failure) -> {
                  if (!rescuing.contains(player.getUniqueId())) {
                    return;
                  }
                  runtime.report(failure);
                  if (failure == null
                      && (rest.isEmpty() || safe(GearRuntime.block(world, ground)))) {
                    land(player, above(world, ground));
                  } else if (rest.isEmpty()) {
                    giveUp(player);
                  } else {
                    bringBack(player, rest);
                  }
                },
                runtime.scheduler().mainThread());
  }

  private static Location above(World world, Cell ground) {
    return new Location(world, ground.x() + 0.5, ground.y() + 1, ground.z() + 0.5);
  }

  private void land(Player player, Location place) {
    var facing = GearRuntime.at(player);
    place.setYaw(facing.getYaw());
    place.setPitch(0);
    player.leaveVehicle();
    player.setGliding(false);
    var _ =
        player
            .teleportAsync(place, TeleportCause.PLUGIN)
            .whenCompleteAsync(
                (moved, failure) -> {
                  if (!rescuing.contains(player.getUniqueId())) {
                    return;
                  }
                  runtime.report(failure);
                  if (!Boolean.TRUE.equals(moved)) {
                    giveUp(player);
                    return;
                  }
                  rescuing.remove(player.getUniqueId());
                  player.setFallDistance(0);
                  player.setVelocity(new Vector(0, 0.45, 0));
                  place.getWorld().spawnParticle(Particle.GUST, place, 3, 0.4, 0.4, 0.4, 0);
                  place.getWorld().playSound(place, Sound.ENTITY_WIND_CHARGE_WIND_BURST, 1, 0.8f);
                  GearRuntime.tell(player, SkygearCopy.doneSaved());
                },
                runtime.scheduler().mainThread());
  }

  /** The charm did not help, so it is whole again. */
  private void giveUp(Player player) {
    rescuing.remove(player.getUniqueId());
    var inventory = player.getInventory();
    items
        .find(inventory, GearKind.SPENT_WIND_CHARM)
        .ifPresent(slot -> inventory.setItem(slot, items.create(GearKind.WIND_CHARM, 1)));
    travellers.charmReadyAt(player.getUniqueId(), runtime.now());
    player.setCooldown(GearItems.CHARM_COOLDOWN, 0);
  }

  /** The client forgets cooldowns when it leaves. */
  @EventHandler
  void onJoin(PlayerJoinEvent event) {
    var left = travellers.recharge(event.getPlayer().getUniqueId());
    if (left.isPositive()) {
      event.getPlayer().setCooldown(GearItems.CHARM_COOLDOWN, GearRuntime.ticks(left));
    }
  }

  /** Someone who leaves mid-rescue is still falling when they return, and needs the charm then. */
  @EventHandler
  void onQuit(PlayerQuitEvent event) {
    var player = event.getPlayer();
    if (rescuing.contains(player.getUniqueId())) {
      giveUp(player);
    }
    footings.remove(player.getUniqueId());
  }
}
