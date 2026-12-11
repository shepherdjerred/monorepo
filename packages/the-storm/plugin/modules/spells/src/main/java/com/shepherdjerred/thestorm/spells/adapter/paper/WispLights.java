package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.spells.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import com.shepherdjerred.thestorm.spells.domain.temporary.Wisps;
import java.time.Duration;
import java.time.InstantSource;
import java.util.List;
import java.util.Optional;
import org.bukkit.Material;
import org.bukkit.Server;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;

/**
 * Moving lights ({@link Wisps}): each sweep, a following light is relit as a short-lived temporary
 * {@code LIGHT} block at its owner's head (or feet, when the head is not in open air) wherever the
 * owner may build. Old lights revert on their own, so a light never stays behind for long, and
 * every light is a recorded temporary block, so a crash cannot leave one either. Main thread only.
 */
public final class WispLights {

  /** One sweep of the ticker: a light due to go out this soon is relit before it does. */
  private static final Duration SWEEP = Duration.ofMillis(250);

  private final Wisps wisps;
  private final TemporaryBlocks blocks;
  private final Guard guard;
  private final Server server;
  private final InstantSource time;

  public WispLights(Wisps wisps, TemporaryBlocks blocks, Guard guard, ServerClock clock) {
    this.wisps = wisps;
    this.blocks = blocks;
    this.guard = guard;
    this.server = clock.server();
    this.time = clock.time();
  }

  /**
   * Makes a light follow {@code owner} for {@code duration}, relit every {@code step} blocks, each
   * light lasting {@code linger}. Casting again renews it.
   */
  public void follow(Player owner, Duration duration, int step, Duration linger) {
    wisps.start(owner.getUniqueId(), time.instant().plus(duration), step, linger);
    tick(owner);
  }

  /** Stops {@code owner}'s light (they left); placed lights revert on their own. */
  public void stop(Player owner) {
    wisps.stop(owner.getUniqueId());
  }

  /** Relights every following light whose owner moved or whose light is about to go out. */
  void tick() {
    for (var id : wisps.active(time.instant())) {
      var owner = server.getPlayer(id);
      if (owner != null) {
        tick(owner);
      }
    }
  }

  private void tick(Player owner) {
    var now = time.instant();
    var linger = wisps.linger(owner.getUniqueId());
    var spot = spot(owner);
    if (linger.isEmpty() || spot.isEmpty()) {
      return;
    }
    var block = spot.get();
    var here =
        new Wisps.Spot(
            block.getWorld().getKey().asString(),
            new BlockPos(block.getX(), block.getY(), block.getZ()));
    if (!wisps.due(owner.getUniqueId(), here, now, SWEEP)
        || guard.denial(owner, ProtectedAction.BUILD, block.getLocation()).isPresent()) {
      return;
    }
    wisps.lit(owner.getUniqueId(), here, now);
    blocks.placePassable(
        List.of(block),
        Material.LIGHT.createBlockData(),
        linger.get(),
        new TemporaryBlocks.GuardedPlacement(() -> owner.isOnline(), ignored -> {}));
  }

  /** The open air at the owner's head, else at their feet. */
  private Optional<Block> spot(Player owner) {
    var head = owner.getEyeLocation().getBlock();
    var feet = head.getRelative(0, -1, 0);
    return blocks.eligiblePassable(List.of(head, feet), Replaceability.Mode.AIR).stream()
        .findFirst();
  }
}
