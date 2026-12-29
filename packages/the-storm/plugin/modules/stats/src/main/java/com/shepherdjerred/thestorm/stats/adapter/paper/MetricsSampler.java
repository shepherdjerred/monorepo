package com.shepherdjerred.thestorm.stats.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.metrics.VoiceTelemetry;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.stats.app.LiveGauges;
import com.shepherdjerred.thestorm.stats.app.PingHistogram;
import com.shepherdjerred.thestorm.stats.app.TickDurationHistogram;
import com.shepherdjerred.thestorm.stats.domain.WorldClassifier;
import java.lang.management.ManagementFactory;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.concurrent.atomic.AtomicReference;
import org.bukkit.Server;
import org.jspecify.annotations.Nullable;

/**
 * Reads server health on the main thread for the metrics endpoint: reuses {@link
 * ServerHealthSampler} for tick rate, tick times and per-world load, adds the median tick time and
 * every online human's ping, and publishes the result for the endpoint's thread.
 */
public final class MetricsSampler {

  /** Secondary metric collectors sampled alongside server health. */
  private record Collectors(PingHistogram pings, VoiceTelemetry voice) {}

  private final Server server;
  private final ServerHealthSampler health;
  private final InstantSource time;
  private final PingHistogram pings;
  private final VoiceTelemetry voice;
  private final TickDurationHistogram tickDuration;
  private final AtomicReference<@Nullable LiveGauges> latest = new AtomicReference<>();

  private MetricsSampler(
      Server server,
      ServerHealthSampler health,
      InstantSource time,
      Collectors collectors,
      TickDurationHistogram tickDuration) {
    this.server = server;
    this.health = health;
    this.time = time;
    this.pings = collectors.pings();
    this.voice = collectors.voice();
    this.tickDuration = tickDuration;
  }

  public static MetricsSampler create(
      ModuleContext context,
      ServerHealthSampler health,
      PingHistogram pings,
      TickDurationHistogram tickDuration) {
    return new MetricsSampler(
        context.plugin().getServer(),
        health,
        context.time(),
        new Collectors(pings, VoiceTelemetry.from(context.services())),
        tickDuration);
  }

  /** Samples now. Main thread only. */
  public void sample() {
    var snapshot = health.sample();
    var ticks = health.tickTimes();
    var worlds = new HashMap<String, LiveGauges.WorldLoad>();
    for (var world : snapshot.worlds()) {
      var paperWorld = requireNonNull(server.getWorld(world.world()));
      worlds.merge(
          WorldClassifier.loadLabel(world.world()),
          new LiveGauges.WorldLoad(
              world.players(),
              world.loadedChunks(),
              world.entities(),
              health.tickableBlockEntities(paperWorld)),
          LiveGauges.WorldLoad::plus);
    }
    var humans = 0;
    var pingMax = 0;
    for (var player : server.getOnlinePlayers()) {
      if (!Humans.isHuman(player)) {
        continue;
      }
      humans++;
      var ping = player.getPing();
      pings.observe(ping);
      pingMax = Math.max(pingMax, ping);
    }
    var voiceSnapshot = voice.snapshot();
    latest.set(
        new LiveGauges(
            time.instant(),
            snapshot.tps1m(),
            snapshot.tps5m(),
            snapshot.tps15m(),
            snapshot.msptAvg(),
            ticks.p50(),
            snapshot.msptP95(),
            snapshot.msptMax(),
            humans,
            snapshot.activeBots(),
            server.getMaxPlayers(),
            pingMax,
            worlds,
            snapshot.simulationLevel(),
            snapshot.simulationDistance(),
            snapshot.monsterCap(),
            snapshot.animalCap(),
            voiceSnapshot.connectedPlayers(),
            voiceSnapshot.activeGroups(),
            tickDuration.snapshot(),
            currentThreadCpuNanos()));
  }

  private static @Nullable Long currentThreadCpuNanos() {
    var threads = ManagementFactory.getThreadMXBean();
    if (!threads.isCurrentThreadCpuTimeSupported() || !threads.isThreadCpuTimeEnabled()) {
      return null;
    }
    long cpuNanos = threads.getCurrentThreadCpuTime();
    return cpuNanos >= 0 ? cpuNanos : null;
  }

  /** The latest sample, or null before the first. Any thread. */
  public @Nullable LiveGauges latest() {
    return latest.get();
  }
}
