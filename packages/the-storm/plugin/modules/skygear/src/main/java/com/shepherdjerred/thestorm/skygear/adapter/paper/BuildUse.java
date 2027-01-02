package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.protection.SettledLand;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.skygear.adapter.paper.GearItems.Gear;
import com.shepherdjerred.thestorm.skygear.domain.BridgePlanner;
import com.shepherdjerred.thestorm.skygear.domain.Deployment;
import com.shepherdjerred.thestorm.skygear.domain.Piece;
import com.shepherdjerred.thestorm.skygear.domain.SkygearCopy;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import org.bukkit.FluidCollisionMode;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.world.ChunkLoadEvent;
import org.bukkit.event.world.WorldLoadEvent;

/** Where players may put bridges and vents, and who may take them down. */
final class BuildUse implements Listener {

  static final String ADMIN = "thestorm.skygear.admin";

  /** How far below a far edge a player may aim and still mean the edge. */
  private static final int EDGE = 3;

  /** Whose land it is and what players are called. */
  record Neighbours(Optional<SettledLand> settled, PlayerNames names) {}

  private final GearRuntime runtime;
  private final Builds builds;
  private final BuildBlocks blocks;
  private final Neighbours neighbours;

  BuildUse(GearRuntime runtime, Builds builds, BuildBlocks blocks, Neighbours neighbours) {
    this.runtime = runtime;
    this.builds = builds;
    this.blocks = blocks;
    this.neighbours = neighbours;
  }

  /** {@code player} unrolls a bridge toward the edge they look at. */
  void bridge(Player player, Gear gear) {
    var longest = Objects.requireNonNull(runtime.config().building().bridges().get(gear.kind()));
    var near = GearRuntime.at(player).subtract(0, 0.01, 0).getBlock();
    var far = edge(player, longest);
    if (!near.getType().isSolid() || far.isEmpty()) {
      runtime.refuse(player, SkygearCopy.refusedAimAtEdge());
      return;
    }
    var world = player.getWorld();
    var planner =
        new BridgePlanner(runtime.config().building().parts(), at -> BuildBlocks.open(world, at));
    var span = new BridgePlanner.Span(GearRuntime.cell(near), GearRuntime.cell(far.orElseThrow()));
    switch (planner.plan(span, longest)) {
      case Result.Ok<List<Piece>, BridgePlanner.Problem>(var pieces) -> build(player, gear, pieces);
      case Result.Err<List<Piece>, BridgePlanner.Problem>(var problem) ->
          runtime.refuse(
              player,
              switch (problem) {
                case NO_GAP -> SkygearCopy.refusedBridgeNoGap();
                case TOO_FAR -> SkygearCopy.refusedBridgeTooShort(longest);
                case TOO_STEEP -> SkygearCopy.refusedBridgeTooSteep();
                case BLOCKED -> SkygearCopy.refusedBridgeBlocked();
              });
    }
  }

  /** The block the player could stand on at the edge they look at. */
  private static Optional<Block> edge(Player player, int longest) {
    var eye = player.getEyeLocation();
    var hit =
        player
            .getWorld()
            .rayTraceBlocks(
                eye, eye.getDirection(), longest * 1.5 + 4, FluidCollisionMode.NEVER, true);
    if (hit == null || hit.getHitBlock() == null) {
      return Optional.empty();
    }
    for (var up = 0; up <= EDGE; up++) {
      var block = hit.getHitBlock().getRelative(0, up, 0);
      if (block.getType().isSolid()
          && block.getRelative(0, 1, 0).isPassable()
          && block.getRelative(0, 2, 0).isPassable()) {
        return Optional.of(block);
      }
    }
    return Optional.empty();
  }

  /** {@code player} sets a vent against the face they clicked. */
  void vent(Player player, Gear gear, Optional<Block> space) {
    var world = player.getWorld();
    var at = space.map(GearRuntime::cell).filter(cell -> BuildBlocks.open(world, cell));
    if (at.isEmpty()) {
      runtime.refuse(player, SkygearCopy.refusedVentSpace());
      return;
    }
    var limits = runtime.config().building().vents();
    var problem =
        builds.book().ventProblem(limits, player.getUniqueId(), world.getName(), at.orElseThrow());
    if (problem.isPresent()) {
      runtime.refuse(
          player,
          switch (problem.orElseThrow()) {
            case TOO_MANY -> SkygearCopy.refusedVentTooMany(limits.perPlayer());
            case TOO_CLOSE -> SkygearCopy.refusedVentTooClose(limits.apart());
          });
      return;
    }
    build(player, gear, List.of(new Piece(at.orElseThrow(), limits.block())));
  }

  private void build(Player player, Gear gear, List<Piece> pieces) {
    var world = player.getWorld();
    for (var piece : pieces) {
      var refusal =
          runtime.buildRefusal(player, GearRuntime.block(world, piece.at()).getLocation());
      if (refusal.isPresent()) {
        runtime.refuse(player, refusal.orElseThrow());
        return;
      }
    }
    if (!blocks.free(world, pieces)) {
      runtime.refuse(player, SkygearCopy.refusedBridgeBlocked());
      return;
    }
    builds.build(player, gear, pieces);
  }

  /** Breaking any part takes the whole thing down, for those who may. Nothing ever drops. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onBreak(BlockBreakEvent event) {
    var built = builds.holding(event.getBlock());
    if (built.isEmpty()) {
      return;
    }
    event.setCancelled(true);
    var player = event.getPlayer();
    if (mayTakeDown(player, built.orElseThrow(), event.getBlock())) {
      builds.takeDown(player, built.orElseThrow());
    } else {
      var _ =
          neighbours
              .names()
              .displayName(built.orElseThrow().owner())
              .thenAccept(owner -> runtime.refuse(player, SkygearCopy.refusedNotYours(owner)));
    }
  }

  /** The owner, staff, and whoever may break blocks on claimed land it stands on. */
  private boolean mayTakeDown(Player player, Deployment built, Block block) {
    return built.owner().equals(player.getUniqueId())
        || player.hasPermission(ADMIN)
        || (claimed(block) && runtime.mayBreak(player, block.getLocation()));
  }

  private boolean claimed(Block block) {
    var chunk = new SettledLand.Chunk(block.getX() >> 4, block.getZ() >> 4);
    return neighbours
        .settled()
        .filter(land -> land.chunks(block.getWorld().getName()).contains(chunk))
        .isPresent();
  }

  @EventHandler
  void onChunkLoad(ChunkLoadEvent event) {
    if (builds.loaded()) {
      blocks.reconcile(event.getChunk());
    }
  }

  @EventHandler
  void onWorldLoad(WorldLoadEvent event) {
    builds.worldLoaded(event.getWorld());
  }

  @EventHandler
  void onJoin(PlayerJoinEvent event) {
    builds.deliver();
  }

  @EventHandler
  void onQuit(PlayerQuitEvent event) {
    builds.left(event.getPlayer());
  }
}
