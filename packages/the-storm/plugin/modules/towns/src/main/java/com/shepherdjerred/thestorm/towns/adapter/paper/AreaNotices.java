package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel.Source;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.area.Area;
import com.shepherdjerred.thestorm.towns.domain.area.AreaMessageMode;
import com.shepherdjerred.thestorm.towns.domain.area.AreaNotice;
import com.shepherdjerred.thestorm.towns.domain.area.AreaThrottle;
import com.shepherdjerred.thestorm.towns.domain.area.AreaTransition;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.time.Duration;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.vehicle.VehicleMoveEvent;
import org.jspecify.annotations.Nullable;

/**
 * Tells a player when they enter or leave Spawn, a town, a camp or another named area, in chat
 * unless they chose a title, the action bar or nothing with {@code /areamessages}. Riders are
 * followed through their vehicle's moves. Joining only notes where the player is. A sealed minigame
 * world is left alone, and the next position outside it is noted silently. The same crossing is
 * repeated at most once per {@link AreaThrottle#COOLDOWN_MILLIS}. Main thread only.
 */
final class AreaNotices implements Listener {

  static final String LABEL = TownsCopy.labelLand();

  private static final Title.Times TIMES =
      Title.Times.times(Duration.ofMillis(250), Duration.ofSeconds(2), Duration.ofMillis(500));

  /** What the listener reads the world and the player's choice from. */
  record Parts(
      TownsState state,
      Set<String> spawnSites,
      SealedWorlds sealed,
      AreaMessageModes modes,
      InstantSource time,
      ActionBarChannel actionBars) {
    Parts {
      spawnSites = Set.copyOf(spawnSites);
    }
  }

  private final Parts parts;
  private final AreaThrottle throttle = new AreaThrottle(AreaThrottle.COOLDOWN_MILLIS);
  private final Map<UUID, Area> last = new HashMap<>();

  AreaNotices(Parts parts) {
    this.parts = parts;
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onMove(PlayerMoveEvent event) {
    if (event.hasChangedBlock()) {
      arrive(event.getPlayer(), event.getTo(), true);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onTeleport(PlayerTeleportEvent event) {
    arrive(event.getPlayer(), event.getTo(), true);
  }

  /**
   * Paper fires no {@link PlayerMoveEvent} for a passenger, so a player riding a horse, boat,
   * minecart or strider is followed through the vehicle's moves instead.
   */
  @EventHandler(priority = EventPriority.MONITOR)
  void onVehicleMove(VehicleMoveEvent event) {
    if (changedBlock(event.getFrom(), event.getTo())) {
      ride(event.getVehicle().getPassengers(), event.getTo());
    }
  }

  /** Each player riding directly in a vehicle that has just moved to {@code to}. */
  private void ride(List<Entity> passengers, Location to) {
    for (var passenger : passengers) {
      if (passenger instanceof Player player) {
        var at = to.clone();
        at.setWorld(player.getWorld());
        arrive(player, at, true);
      }
    }
  }

  private static boolean changedBlock(Location from, Location to) {
    return from.getBlockX() != to.getBlockX()
        || from.getBlockY() != to.getBlockY()
        || from.getBlockZ() != to.getBlockZ()
        || !Objects.equals(from.getWorld(), to.getWorld());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onRespawn(PlayerRespawnEvent event) {
    arrive(event.getPlayer(), event.getRespawnLocation(), true);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onJoin(PlayerJoinEvent event) {
    arrive(event.getPlayer(), event.getPlayer().getLocation(), false);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    forget(event.getPlayer().getUniqueId());
  }

  private void arrive(Player player, @Nullable Location at, boolean announce) {
    if (!Humans.isHuman(player)) {
      return;
    }
    var world = at == null ? null : at.getWorld();
    if (at == null || world == null) {
      throw new IllegalArgumentException("a player position has no world: " + at);
    }
    var id = player.getUniqueId();
    if (parts.sealed().isSealed(world)) {
      forget(id);
      return;
    }
    var land =
        parts.state().landAt(world.getName(), at.getBlockX(), at.getBlockY(), at.getBlockZ());
    var found = Area.of(land, this::town, parts.spawnSites());
    if (found.isEmpty()) {
      return;
    }
    var area = found.get();
    var previous = last.put(id, area);
    if (!announce || previous == null) {
      return;
    }
    var transition = AreaTransition.between(previous, area);
    if (transition.isEmpty()) {
      return;
    }
    var arena = previous.kind() == Area.Kind.ARENA || area.kind() == Area.Kind.ARENA;
    var mode = parts.modes().read(player, arena ? AreaMessageMode.TITLE : AreaMessageMode.DEFAULT);
    if (mode != AreaMessageMode.OFF
        && throttle.shouldTell(id, previous, area, parts.time().millis())) {
      show(player, transition.get(), mode);
    }
  }

  private void show(Player player, AreaNotice notice, AreaMessageMode mode) {
    switch (mode) {
      case CHAT -> player.sendMessage(HouseStyle.info(LABEL, Component.text(notice.line())));
      case TITLE ->
          player.showTitle(
              Title.title(
                  Component.text(notice.title(), HouseStyle.BRAND),
                  Component.text(notice.subtitle(), NamedTextColor.GRAY),
                  TIMES));
      case ACTIONBAR ->
          parts
              .actionBars()
              .show(player, Source.AREA, Component.text(notice.line(), HouseStyle.BRAND));
      case OFF -> {
        // No message to render.
      }
    }
  }

  private void forget(UUID player) {
    last.remove(player);
    throttle.forget(player);
  }

  /** The town holding a claim; a claim always belongs to a town that exists. */
  private Town town(UUID townId) {
    return parts
        .state()
        .town(townId)
        .orElseThrow(() -> new IllegalStateException("no town " + townId + " holds a claim"));
  }
}
