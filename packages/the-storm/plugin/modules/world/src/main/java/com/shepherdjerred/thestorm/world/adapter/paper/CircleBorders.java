package com.shepherdjerred.thestorm.world.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.destroystokyo.paper.event.player.PlayerPostRespawnEvent;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel.Source;
import com.shepherdjerred.thestorm.world.domain.CircleEdge;
import com.shepherdjerred.thestorm.world.domain.EdgeWalls;
import com.shepherdjerred.thestorm.world.domain.WorldCopy;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executor;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.vehicle.VehicleMoveEvent;
import org.bukkit.util.Vector;

/**
 * Keeps players inside circular borders. The native square border at the same diameter remains the
 * hard limit for chunks and entities. Near the circle, each player is shown a vanilla border of
 * their own with a corner on the circle, so their client stops them there like at any vanilla
 * border; the server refuses any move or teleport past the disc as a backstop. Reaching the edge
 * never teleports anyone.
 */
final class CircleBorders implements Listener {

  private static final Component EDGE =
      Component.text(WorldCopy.borderEdgeReached(), NamedTextColor.GRAY);

  private final Map<String, CircleEdge> edges = new HashMap<>();
  private final Executor mainThread;
  private final WallDisplay display;
  private final ActionBarChannel actionBars;
  private final EdgeWalls walls = new EdgeWalls();
  private final Set<UUID> returning = new HashSet<>();

  CircleBorders(
      List<CircleEdge> edges,
      Executor mainThread,
      WallDisplay display,
      ActionBarChannel actionBars) {
    for (var edge : edges) {
      this.edges.put(edge.world(), edge);
    }
    this.mainThread = mainThread;
    this.display = display;
    this.actionBars = actionBars;
  }

  /**
   * Checks every position change, including ones inside a single block: a step that crosses the
   * circle without leaving its block is still a step past the edge.
   */
  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onMove(PlayerMoveEvent event) {
    if (!event.hasChangedPosition()) {
      return;
    }
    var from = event.getFrom();
    var to = event.getTo();
    if (!allows(from, to)) {
      event.setCancelled(true);
      actionBars.show(event.getPlayer(), Source.BORDER, EDGE);
      showWall(event.getPlayer(), from);
      return;
    }
    showWall(event.getPlayer(), to);
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onTeleport(PlayerTeleportEvent event) {
    if (!inside(event.getTo())) {
      event.setCancelled(true);
      actionBars.show(event.getPlayer(), Source.BORDER, EDGE);
    }
  }

  /** A teleport within a world sends no border, so the wall follows the player directly. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onTeleported(PlayerTeleportEvent event) {
    var to = event.getTo();
    if (to.getWorld().equals(event.getFrom().getWorld())) {
      resetWall(event.getPlayer(), to);
    }
  }

  /**
   * Stops a ridden vehicle at the edge by putting it back where it was, rider still aboard. The
   * rider's client collides with their wall first; this catches anything it lets through.
   */
  @EventHandler
  public void onVehicleMove(VehicleMoveEvent event) {
    var vehicle = event.getVehicle();
    var riders =
        vehicle.getPassengers().stream()
            .filter(Player.class::isInstance)
            .map(Player.class::cast)
            .toList();
    if (riders.isEmpty()) {
      return;
    }
    var from = event.getFrom();
    var to = event.getTo();
    if (allows(from, to)) {
      riders.forEach(rider -> showWall(rider, to));
      return;
    }
    var back = from.clone();
    back.setYaw(to.getYaw());
    back.setPitch(to.getPitch());
    vehicle.teleport(back);
    vehicle.setVelocity(new Vector());
    for (var rider : riders) {
      actionBars.show(rider, Source.BORDER, EDGE);
      showWall(rider, back);
    }
  }

  @EventHandler
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    var at = requireNonNull(player.getLocation());
    if (!inside(at)) {
      returnInside(player);
    }
    resetWall(player, at);
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  public void onRespawn(PlayerRespawnEvent event) {
    if (!inside(event.getRespawnLocation())) {
      event.setRespawnLocation(event.getRespawnLocation().getWorld().getSpawnLocation());
    }
  }

  /** Respawning resends the world's border to the client, so the wall is sent again. */
  @EventHandler
  public void onPostRespawn(PlayerPostRespawnEvent event) {
    resetWall(event.getPlayer(), event.getRespawnedLocation());
  }

  /** Changing worlds resends the new world's border to the client. */
  @EventHandler
  public void onChangedWorld(PlayerChangedWorldEvent event) {
    resetWall(event.getPlayer(), requireNonNull(event.getPlayer().getLocation()));
  }

  @EventHandler
  public void onQuit(PlayerQuitEvent event) {
    walls.forget(event.getPlayer().getUniqueId());
    returning.remove(event.getPlayer().getUniqueId());
  }

  private Optional<CircleEdge> edge(World world) {
    return Optional.ofNullable(edges.get(world.getName()));
  }

  private boolean inside(Location location) {
    return edge(location.getWorld())
        .map(edge -> edge.contains(location.getX(), location.getZ()))
        .orElse(true);
  }

  private boolean allows(Location from, Location to) {
    if (!from.getWorld().equals(to.getWorld())) {
      return inside(to);
    }
    return edge(to.getWorld())
        .map(edge -> edge.allows(from.getX(), from.getZ(), to.getX(), to.getZ()))
        .orElse(true);
  }

  private void showWall(Player player, Location at) {
    walls
        .at(player.getUniqueId(), edge(at.getWorld()), at.getX(), at.getZ())
        .ifPresent(change -> apply(player, change));
  }

  private void resetWall(Player player, Location at) {
    walls
        .reset(player.getUniqueId(), edge(at.getWorld()), at.getX(), at.getZ())
        .ifPresent(change -> apply(player, change));
  }

  private void apply(Player player, EdgeWalls.Change change) {
    switch (change) {
      case EdgeWalls.Show show -> display.show(player, show.wall());
      case EdgeWalls.Clear _ -> display.clear(player);
    }
  }

  /**
   * Returns a player whose saved position is outside the disc (after a border shrinks) to the
   * verified world spawn. A radial surface projection is unsafe over Skylands/End void or the
   * Nether roof. Load the spawn chunk off-thread; leave a player alone if another teleport already
   * brought them inside.
   */
  private void returnInside(Player player) {
    var at = requireNonNull(player.getLocation());
    if (edge(at.getWorld()).isEmpty() || !returning.add(player.getUniqueId())) {
      return;
    }
    var world = at.getWorld();
    var destination = world.getSpawnLocation();
    world
        .getChunkAtAsync(destination.getBlockX() >> 4, destination.getBlockZ() >> 4)
        .thenAcceptAsync(
            chunk -> {
              returning.remove(player.getUniqueId());
              if (!player.isOnline() || !player.getWorld().equals(world)) {
                return;
              }
              var now = requireNonNull(player.getLocation());
              if (inside(now)) {
                return;
              }
              destination.setYaw(now.getYaw());
              destination.setPitch(now.getPitch());
              player.teleport(destination);
              actionBars.show(player, Source.BORDER, EDGE);
            },
            mainThread)
        .exceptionally(failure -> {
          mainThread.execute(() -> returning.remove(player.getUniqueId()));
          return null;
        });
  }
}
