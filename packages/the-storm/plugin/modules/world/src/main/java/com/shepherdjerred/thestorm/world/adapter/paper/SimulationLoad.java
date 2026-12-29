package com.shepherdjerred.thestorm.world.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.world.adapter.remote.FlagsSimulationGate;
import com.shepherdjerred.thestorm.world.app.SimulationState;
import com.shepherdjerred.thestorm.world.domain.SimulationGovernor;
import com.shepherdjerred.thestorm.world.domain.SimulationGovernor.EmergencySettings;
import java.time.Duration;
import java.time.InstantSource;
import java.util.List;
import org.bukkit.Server;
import org.bukkit.entity.SpawnCategory;
import org.jspecify.annotations.Nullable;

/**
 * Applies one governor level to the survival worlds. Search and Destroy, the arena, creative,
 * settlement, and rustworks are not in the list. A missing world is skipped. Flag off and {@link
 * #close()} put every present world back on today's ceilings.
 */
public final class SimulationLoad implements SimulationState, AutoCloseable {

  /** Survival worlds whose simulation distance and monster and animal caps move together. */
  public static final List<String> WORLDS =
      List.of("frontier", "world", "world_nether", "world_the_end", "map2", "skylands");

  private static final Duration PERIOD = Duration.ofSeconds(5);

  private final Server server;
  private final Scheduler scheduler;
  private final InstantSource time;
  private final SimulationGovernor governor = new SimulationGovernor();
  private final @Nullable FlagsSimulationGate flags;
  private @Nullable Cancellable task;

  public SimulationLoad(
      Server server, Scheduler scheduler, @Nullable FlagsSimulationGate flags, InstantSource time) {
    this.server = server;
    this.scheduler = scheduler;
    this.flags = flags;
    this.time = time;
  }

  /** Samples immediately, then every five seconds, on the main thread. */
  public void start() {
    task = scheduler.repeatOnMainThread(PERIOD, PERIOD, this::tick);
    tick();
  }

  @Override
  public SimulationSnapshot current() {
    var limits = governor.limits();
    return new SimulationSnapshot(
        governor.level(), limits.simulationDistance(), limits.monsters(), limits.animals());
  }

  private void tick() {
    var now = time.instant();
    if (flags != null) {
      flags.refresh(now);
    }
    if (flags != null && !flags.enabled()) {
      governor.restoreCeiling();
    } else {
      var emergency = flags == null ? EmergencySettings.OFF : flags.emergencySettings();
      governor.observe(now, meanTick(), humansPresent(), emergency);
    }
    apply(governor.limits());
  }

  private double meanTick() {
    return server.getAverageTickTime();
  }

  private boolean humansPresent() {
    for (var name : WORLDS) {
      var world = server.getWorld(name);
      if (world == null) {
        continue;
      }
      for (var player : world.getPlayers()) {
        if (Humans.isHuman(player)) {
          return true;
        }
      }
    }
    return false;
  }

  private void apply(SimulationGovernor.Limits limits) {
    for (var name : WORLDS) {
      var world = server.getWorld(name);
      if (world == null) {
        continue;
      }
      world.setSimulationDistance(limits.simulationDistance());
      world.setSpawnLimit(SpawnCategory.MONSTER, limits.monsters());
      world.setSpawnLimit(SpawnCategory.ANIMAL, limits.animals());
    }
  }

  @Override
  public void close() {
    if (task != null) {
      task.cancel();
      task = null;
    }
    governor.restoreCeiling();
    apply(governor.limits());
    if (flags != null) {
      flags.close();
    }
  }
}
