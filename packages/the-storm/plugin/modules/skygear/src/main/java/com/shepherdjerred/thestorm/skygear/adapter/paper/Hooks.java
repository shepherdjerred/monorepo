package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.core.flight.FlightChecks;
import com.shepherdjerred.thestorm.qol.app.CombatStatus;
import com.shepherdjerred.thestorm.skygear.domain.Cooldowns;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.HookRide;
import com.shepherdjerred.thestorm.skygear.domain.SkygearCopy;
import com.shepherdjerred.thestorm.skygear.domain.Vec;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.bukkit.FluidCollisionMode;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDamageEvent.DamageCause;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.util.RayTraceResult;
import org.jspecify.annotations.Nullable;

/** The grappling hooks: pull their user to a block, then let them land softly once. */
final class Hooks implements Listener {

  /** The anti-cheat stays out of it this long after letting go, while the momentum settles. */
  private static final Duration SETTLE = Duration.ofMillis(500);

  /** A player on the rope, or just off it and not yet landed. */
  private static final class Swing {
    private final HookRide ride;
    private final Vec target;
    private boolean pulling = true;
    private Instant softUntil = Instant.MAX;
    private Instant settledAt = Instant.MAX;

    private Swing(HookRide ride, Vec target) {
      this.ride = ride;
      this.target = target;
    }
  }

  private final GearRuntime runtime;
  private final CombatStatus combat;
  private final FlightChecks checks;
  private final Cooldowns cooldowns = new Cooldowns();
  private final Map<UUID, Swing> swings = new HashMap<>();

  Hooks(GearRuntime runtime, CombatStatus combat, FlightChecks checks) {
    this.runtime = runtime;
    this.combat = combat;
    this.checks = checks;
  }

  /** {@code player} throws a hook of {@code kind} at what they look at. */
  void use(Player player, GearKind kind) {
    var id = player.getUniqueId();
    var hook = Objects.requireNonNull(runtime.config().movement().hooks().get(kind));
    if (combat.inCombat(id)) {
      runtime.refuse(player, SkygearCopy.refusedFighting());
      return;
    }
    var left = cooldowns.left(id, runtime.now());
    if (left.isPositive()) {
      runtime.refuse(player, left);
      return;
    }
    var hit = aim(player, hook.range());
    if (hit == null || hit.getHitBlock() == null) {
      runtime.refuse(player, SkygearCopy.refusedOutOfReach(hook.range()));
      return;
    }
    var refusal = runtime.hookRefusal(player, hit.getHitBlock().getLocation());
    if (refusal.isPresent()) {
      runtime.refuse(player, refusal.orElseThrow());
      return;
    }
    if (!checks.beginAssistance(id)) {
      runtime.refuse(player, SkygearCopy.refusedNotReady());
      return;
    }
    cooldowns.start(id, runtime.now().plus(hook.recharge()));
    player.setCooldown(GearItems.HOOK_COOLDOWN, GearRuntime.ticks(hook.recharge()));
    player.leaveVehicle();
    player.setGliding(false);
    var target = target(hit, hit.getHitBlock());
    swings.put(id, new Swing(new HookRide(target, runtime.config().movement().pull()), target));
    player.getWorld().playSound(GearRuntime.at(player), Sound.ENTITY_FISHING_BOBBER_THROW, 1, 0.7f);
  }

  private static @Nullable RayTraceResult aim(Player player, int range) {
    var eye = player.getEyeLocation();
    return player
        .getWorld()
        .rayTraceBlocks(eye, eye.getDirection(), range, FluidCollisionMode.NEVER, true);
  }

  /** Where the user's feet should end up: on the block when there is room, else against it. */
  private static Vec target(RayTraceResult hit, Block block) {
    if (block.getRelative(0, 1, 0).isPassable() && block.getRelative(0, 2, 0).isPassable()) {
      return new Vec(block.getX() + 0.5, block.getY() + 1, block.getZ() + 0.5);
    }
    var at = hit.getHitPosition();
    var face = Objects.requireNonNull(hit.getHitBlockFace());
    var drop = face.getModY() < 0 ? 1.9 : 0.9;
    return new Vec(
        at.getX() + face.getModX() * 0.5, at.getY() - drop, at.getZ() + face.getModZ() * 0.5);
  }

  /** Every tick. */
  void tick() {
    var now = runtime.now();
    for (var id : List.copyOf(swings.keySet())) {
      var player = runtime.server().getPlayer(id);
      var swing = Objects.requireNonNull(swings.get(id));
      if (player == null) {
        drop(id);
      } else if (swing.pulling) {
        pull(player, swing);
      } else {
        settle(player, swing, now);
      }
    }
  }

  private void pull(Player player, Swing swing) {
    if (!runtime.works(player)) {
      drop(player.getUniqueId());
      return;
    }
    var at = GearRuntime.at(player);
    switch (swing.ride.next(GearRuntime.vec(at), player.isSneaking())) {
      case HookRide.Step.Pull(var velocity) -> {
        player.setVelocity(GearRuntime.vector(velocity));
        rope(player, swing.target);
      }
      case HookRide.Step.Arrive(var velocity) -> {
        player.setVelocity(GearRuntime.vector(velocity));
        letGo(player, swing);
      }
      case HookRide.Step.LetGo() -> letGo(player, swing);
    }
  }

  private void letGo(Player player, Swing swing) {
    swing.pulling = false;
    player.setFallDistance(0);
    swing.softUntil = runtime.now().plus(runtime.config().movement().pull().softLanding());
    swing.settledAt = runtime.now().plus(SETTLE);
  }

  private void settle(Player player, Swing swing, Instant now) {
    if (now.isBefore(swing.settledAt)) {
      return;
    }
    checks.endAssistance(player.getUniqueId());
    // A landing hurts before this tick sees the ground, so the soft landing has already counted.
    if (GearRuntime.onGround(player) || !now.isBefore(swing.softUntil)) {
      swings.remove(player.getUniqueId());
    }
  }

  private void rope(Player player, Vec target) {
    var hand = player.getEyeLocation().subtract(0, 0.4, 0);
    var along = GearRuntime.vector(target.minus(GearRuntime.vec(hand)));
    var steps = Math.max(1, (int) (along.length() / 1.5));
    along.multiply(1.0 / steps);
    for (var step = 0; step < steps; step++) {
      hand.getWorld().spawnParticle(Particle.CRIT, hand.add(along), 1, 0, 0, 0, 0);
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onFall(EntityDamageEvent event) {
    if (event.getCause() == DamageCause.FALL
        && swings.containsKey(event.getEntity().getUniqueId())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onTeleport(PlayerTeleportEvent event) {
    drop(event.getPlayer().getUniqueId());
  }

  @EventHandler
  void onDeath(PlayerDeathEvent event) {
    drop(event.getEntity().getUniqueId());
  }

  @EventHandler
  void onQuit(PlayerQuitEvent event) {
    drop(event.getPlayer().getUniqueId());
  }

  private void drop(UUID player) {
    if (swings.remove(player) != null) {
      checks.endAssistance(player);
    }
  }

  void stop() {
    swings.clear();
    checks.stop();
  }

  /** Whether {@code player} is being pulled right now. */
  boolean pulling(Player player) {
    var swing = swings.get(player.getUniqueId());
    return swing != null && swing.pulling;
  }
}
