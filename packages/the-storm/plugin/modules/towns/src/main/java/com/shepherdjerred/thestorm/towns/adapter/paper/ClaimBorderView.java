package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.map.ClaimBorders;
import com.shepherdjerred.thestorm.towns.domain.map.ClaimBorders.Holder;
import com.shepherdjerred.thestorm.towns.domain.map.ClaimBorders.Segment;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Color;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.jspecify.annotations.Nullable;

/**
 * Draws claim borders around players who asked to see them, in dust only they can see: green for
 * their holding's shared land, gold for their own personal chunks, red for every other camp or
 * town. It reads the in-memory claims only and runs while anyone is watching.
 */
final class ClaimBorderView implements Listener {

  private static final Duration EVERY = Duration.ofMillis(500);
  private static final int RADIUS_CHUNKS = 3;
  private static final double REACH = 48;
  private static final double[] HEIGHTS = {0.2, 1.2, 2.2};
  private static final double INSET = 0.2;
  private static final float SIZE = 1.0f;
  private static final Particle.DustOptions SHARED =
      new Particle.DustOptions(Color.fromRGB(0x55, 0xFF, 0x55), SIZE);
  private static final Particle.DustOptions PERSONAL =
      new Particle.DustOptions(Color.fromRGB(0xFF, 0xAA, 0x00), SIZE);
  private static final Particle.DustOptions OTHERS =
      new Particle.DustOptions(Color.fromRGB(0xFF, 0x55, 0x55), SIZE);

  private final ModuleContext context;
  private final TownsState state;
  private final Map<UUID, Viewing> viewers = new HashMap<>();
  private @Nullable Cancellable task;

  /**
   * One player's view.
   *
   * @param until when it ends
   * @param asked true when the player asked with {@code /claim show}, so the command hides it
   */
  private record Viewing(Instant until, boolean asked) {}

  ClaimBorderView(ModuleContext context, TownsState state) {
    this.context = context;
    this.state = state;
  }

  /** Shows {@code player} the borders around them for at least {@code duration}. */
  void show(Player player, Duration duration) {
    var until = context.time().instant().plus(duration);
    viewers.merge(
        player.getUniqueId(),
        new Viewing(until, false),
        (current, next) ->
            new Viewing(
                current.until().isAfter(next.until()) ? current.until() : next.until(),
                current.asked()));
    run();
  }

  /**
   * Hides the borders {@code player} asked to see, or shows them for {@code duration}.
   *
   * @return true when the borders are now showing
   */
  boolean toggle(Player player, Duration duration) {
    var current = viewers.get(player.getUniqueId());
    if (current != null && current.asked()) {
      stop(player.getUniqueId());
      return false;
    }
    var until = context.time().instant().plus(duration);
    if (current != null && current.until().isAfter(until)) {
      until = current.until();
    }
    viewers.put(player.getUniqueId(), new Viewing(until, true));
    run();
    return true;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    stop(event.getPlayer().getUniqueId());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onWorldChange(PlayerChangedWorldEvent event) {
    stop(event.getPlayer().getUniqueId());
  }

  private void stop(UUID player) {
    viewers.remove(player);
    if (viewers.isEmpty() && task != null) {
      task.cancel();
      task = null;
    }
  }

  private void run() {
    if (task == null && !viewers.isEmpty()) {
      task = context.scheduler().repeatOnMainThread(Duration.ZERO, EVERY, this::draw);
    }
  }

  private void draw() {
    var now = context.time().instant();
    var server = context.plugin().getServer();
    for (var entry : List.copyOf(viewers.entrySet())) {
      var player = server.getPlayer(entry.getKey());
      if (player == null || !now.isBefore(entry.getValue().until())) {
        stop(entry.getKey());
      } else {
        draw(player);
      }
    }
  }

  private void draw(Player player) {
    var at = Guard.position(player);
    var world = Guard.world(at).getName();
    var viewer = player.getUniqueId();
    var segments =
        ClaimBorders.around(
            ChunkPos.ofBlock(world, at.getBlockX(), at.getBlockZ()),
            RADIUS_CHUNKS,
            chunk -> state.claimAt(chunk).map(claim -> Holder.seenBy(claim, viewer)));
    var town = state.townIdOf(viewer);
    for (var segment : segments) {
      draw(player, at, segment, colour(segment.holder(), town));
    }
  }

  private static Particle.DustOptions colour(Holder holder, Optional<UUID> viewersTown) {
    if (!viewersTown.equals(Optional.of(holder.townId()))) {
      return OTHERS;
    }
    return holder.resident().isPresent() ? PERSONAL : SHARED;
  }

  /** One dust mote per block along {@code segment}, set just inside the held land. */
  private static void draw(
      Player player, Location at, Segment segment, Particle.DustOptions colour) {
    var side = segment.side();
    var across = segment.line() - side.dx() * INSET - side.dz() * INSET;
    for (var along = segment.from(); along < segment.to(); along++) {
      var x = side.alongX() ? along + 0.5 : across;
      var z = side.alongX() ? across : along + 0.5;
      var dx = x - at.getX();
      var dz = z - at.getZ();
      if (dx * dx + dz * dz <= REACH * REACH) {
        for (var height : HEIGHTS) {
          player.spawnParticle(Particle.DUST, x, at.getY() + height, z, 1, 0, 0, 0, 0, colour);
        }
      }
    }
  }
}
