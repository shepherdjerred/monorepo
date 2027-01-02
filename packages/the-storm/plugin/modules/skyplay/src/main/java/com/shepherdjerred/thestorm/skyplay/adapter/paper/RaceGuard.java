package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.destroystokyo.paper.event.player.PlayerPickupExperienceEvent;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.skyplay.adapter.paper.Racer.Stage;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayCopy;
import com.shepherdjerred.thestorm.skyplay.domain.race.RacesConfig;
import io.papermc.paper.event.player.PrePlayerAttackEntityEvent;
import java.util.Locale;
import java.util.regex.Pattern;
import net.kyori.adventure.text.Component;
import org.bukkit.block.Block;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.Cancellable;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityMountEvent;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.entity.EntityToggleGlideEvent;
import org.bukkit.event.entity.ProjectileLaunchEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerInteractAtEntityEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerPickupArrowEvent;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.event.player.PlayerTeleportEvent;

/**
 * Racers do nothing but fly: nothing leaves or enters what they carry, nothing hurts or moves them,
 * and the only command they have is the way out. Everyone else leaves the way clear.
 */
final class RaceGuard implements Listener {

  private static final Pattern LEAVE = Pattern.compile("/(thestorm:)?race leave");

  private final Races races;
  private final RacesConfig config;
  private final String world;

  RaceGuard(Races races, RacesConfig config, String world) {
    this.races = races;
    this.config = config;
    this.world = world;
  }

  private void refuse(Entity entity, Cancellable event) {
    if (races.racer(entity.getUniqueId()).isPresent()) {
      event.setCancelled(true);
    }
  }

  /** A racer is held until the countdown ends, but may look around. */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onHeld(PlayerMoveEvent event) {
    if (event.hasChangedPosition()
        && races
            .racer(event.getPlayer().getUniqueId())
            .filter(racer -> racer.stage() != Stage.FLYING)
            .isPresent()) {
      var stay = event.getFrom().clone();
      stay.setRotation(event.getTo().getYaw(), event.getTo().getPitch());
      event.setTo(stay);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onMove(PlayerMoveEvent event) {
    races
        .racer(event.getPlayer().getUniqueId())
        .ifPresent(racer -> races.moved(racer, event.getFrom(), event.getTo()));
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onTeleport(PlayerTeleportEvent event) {
    if (races
        .racer(event.getPlayer().getUniqueId())
        .filter(racer -> !racer.carried())
        .isPresent()) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onGlide(EntityToggleGlideEvent event) {
    if (!event.isGliding()
        && races.racer(event.getEntity().getUniqueId()).filter(races::launching).isPresent()) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onGameMode(PlayerGameModeChangeEvent event) {
    if (races
        .racer(event.getPlayer().getUniqueId())
        .filter(racer -> !racer.carried())
        .isPresent()) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onCommand(PlayerCommandPreprocessEvent event) {
    var command = event.getMessage().strip().toLowerCase(Locale.ROOT);
    if (races.racer(event.getPlayer().getUniqueId()).isPresent()
        && !LEAVE.matcher(command).matches()) {
      event.setCancelled(true);
      event
          .getPlayer()
          .sendMessage(
              HouseStyle.error(SkyplayCopy.raceLabel(), Component.text(SkyplayCopy.raceLocked())));
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onDrop(PlayerDropItemEvent event) {
    refuse(event.getPlayer(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onSwap(PlayerSwapHandItemsEvent event) {
    refuse(event.getPlayer(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onClick(InventoryClickEvent event) {
    refuse(event.getWhoClicked(), event);
    // Nor does anyone who looks into a racer's inventory take the glider out of it.
    if (LoanedGlider.is(event.getCurrentItem()) || LoanedGlider.is(event.getCursor())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onDrag(InventoryDragEvent event) {
    refuse(event.getWhoClicked(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onOpen(InventoryOpenEvent event) {
    refuse(event.getPlayer(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onPickup(EntityPickupItemEvent event) {
    refuse(event.getEntity(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onPickupArrow(PlayerPickupArrowEvent event) {
    refuse(event.getPlayer(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onPickupExperience(PlayerPickupExperienceEvent event) {
    refuse(event.getPlayer(), event);
  }

  /** Not {@code ignoreCancelled}: a click in the air arrives cancelled. */
  @EventHandler(priority = EventPriority.LOWEST)
  void onInteract(PlayerInteractEvent event) {
    refuse(event.getPlayer(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onInteractEntity(PlayerInteractEntityEvent event) {
    refuse(event.getPlayer(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onInteractAtEntity(PlayerInteractAtEntityEvent event) {
    refuse(event.getPlayer(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onAttack(PrePlayerAttackEntityEvent event) {
    refuse(event.getPlayer(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onShoot(ProjectileLaunchEvent event) {
    if (event.getEntity().getShooter() instanceof Player shooter) {
      refuse(shooter, event);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onDamage(EntityDamageEvent event) {
    refuse(event.getEntity(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onMount(EntityMountEvent event) {
    refuse(event.getEntity(), event);
    refuse(event.getMount(), event);
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onPlace(BlockPlaceEvent event) {
    keepClear(event.getPlayer(), event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onEmptyBucket(PlayerBucketEmptyEvent event) {
    keepClear(event.getPlayer(), event.getBlock(), event);
  }

  private void keepClear(Player player, Block block, Cancellable event) {
    if (!block.getWorld().getName().equals(world)) {
      return;
    }
    var at = Places.point(block.getLocation().toCenterLocation());
    if (config.courses().stream()
        .anyMatch(course -> course.distance(at) <= config.rules().clear())) {
      event.setCancelled(true);
      player.sendMessage(
          HouseStyle.error(SkyplayCopy.raceLabel(), Component.text(SkyplayCopy.raceKeepClear())));
    }
  }
}
