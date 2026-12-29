package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import java.lang.management.GarbageCollectorMXBean;
import java.lang.management.ManagementFactory;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.ToIntFunction;
import org.jspecify.annotations.Nullable;

/**
 * Renders the plugin's metrics in the Prometheus text exposition format (version 0.0.4): the latest
 * main-thread {@link LiveGauges}, tick and ping histograms, JVM memory, GC and threads, and every
 * counter registered in core's {@link GameMetrics}. Safe to call from any thread.
 */
public final class PrometheusText {

  public static final String CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";

  private PrometheusText() {}

  /** Everything the endpoint reports. {@code gauges} is null until the first sample. */
  public record Sources(
      @Nullable LiveGauges gauges, PingHistogram.Snapshot pings, GameMetrics metrics) {}

  /** One series' label names and their values, in order. */
  private record Labels(List<String> names, List<String> values) {
    static final Labels NONE = new Labels(List.of(), List.of());

    static Labels of(String name, String value) {
      return new Labels(List.of(name), List.of(value));
    }
  }

  public static String render(Sources sources, Instant now) {
    var out = new Writer();
    var gauges = sources.gauges();
    if (gauges != null) {
      out.gauges(gauges, now);
    }
    out.pings(sources.pings());
    out.jvm();
    for (var counter : sources.metrics().counters()) {
      out.counter(counter);
    }
    return out.toString();
  }

  /** Appends metric families to one exposition body. */
  private static final class Writer {

    private final StringBuilder out = new StringBuilder(8192);

    void gauges(LiveGauges gauges, Instant now) {
      header("thestorm_tps", "gauge", "Paper ticks per second over each window.");
      sample("thestorm_tps", Labels.of("window", "1m"), gauges.tps1m());
      sample("thestorm_tps", Labels.of("window", "5m"), gauges.tps5m());
      sample("thestorm_tps", Labels.of("window", "15m"), gauges.tps15m());
      var mspt = "thestorm_mspt_milliseconds";
      header(mspt, "gauge", "Tick time over the last 100 ticks, in ms.");
      sample(mspt, Labels.of("stat", "avg"), gauges.msptAvg());
      sample(mspt, Labels.of("stat", "p50"), gauges.msptP50());
      sample(mspt, Labels.of("stat", "p95"), gauges.msptP95());
      sample(mspt, Labels.of("stat", "max"), gauges.msptMax());
      gauge(
          "thestorm_health_sample_age_seconds",
          "Seconds since the main thread last sampled server health; grows while it is stalled.",
          Math.max(0.0, Duration.between(gauges.sampledAt(), now).toMillis() / 1000.0));
      gauge("thestorm_players_online", "Online human players.", gauges.playersOnline());
      gauge("thestorm_bots_online", "Online bot players.", gauges.botsOnline());
      gauge("thestorm_players_max", "Configured maximum players.", gauges.playersMax());
      gauge(
          "thestorm_voice_connected_players",
          "Online humans currently connected to Simple Voice Chat.",
          gauges.voiceConnectedPlayers());
      gauge(
          "thestorm_voice_active_groups",
          "Active Simple Voice Chat groups.",
          gauges.voiceActiveGroups());
      gauge(
          "thestorm_player_ping_max_milliseconds",
          "Highest current ping among online humans, in ms.",
          gauges.pingMaxMs());
      var worlds = new TreeMap<>(gauges.worlds());
      header("thestorm_world_players", "gauge", "Online humans per world.");
      worldSamples("thestorm_world_players", worlds, LiveGauges.WorldLoad::players);
      header("thestorm_world_loaded_chunks", "gauge", "Loaded chunks per world.");
      worldSamples("thestorm_world_loaded_chunks", worlds, LiveGauges.WorldLoad::loadedChunks);
      header("thestorm_world_entities", "gauge", "Entities per world.");
      worldSamples("thestorm_world_entities", worlds, LiveGauges.WorldLoad::entities);
      header(
          "thestorm_world_tickable_block_entities", "gauge", "Tickable block entities per world.");
      worldSamples(
          "thestorm_world_tickable_block_entities",
          worlds,
          LiveGauges.WorldLoad::tickableBlockEntities);
      tickDurations(gauges.tickDuration());
      if (gauges.mainThreadCpuNanos() != null) {
        var cpu = "thestorm_main_thread_cpu_seconds_total";
        header(cpu, "counter", "CPU seconds used by the server main thread.");
        sample(cpu, Labels.NONE, gauges.mainThreadCpuNanos().longValue() / 1_000_000_000.0);
      }
      if (gauges.simulationLevel() != null
          && gauges.simulationDistance() != null
          && gauges.monsterCap() != null
          && gauges.animalCap() != null) {
        gauge(
            "thestorm_simulation_level",
            "Survival governor level, 0 vanilla through 5 today's ceilings.",
            gauges.simulationLevel().intValue());
        gauge(
            "thestorm_simulation_distance",
            "Simulation distance the governor is applying to survival worlds.",
            gauges.simulationDistance().intValue());
        gauge(
            "thestorm_monster_spawn_limit",
            "Per-player monster cap the governor is applying.",
            gauges.monsterCap().intValue());
        gauge(
            "thestorm_animal_spawn_limit",
            "Per-player animal cap the governor is applying.",
            gauges.animalCap().intValue());
      }
    }

    private void worldSamples(
        String name,
        Map<String, LiveGauges.WorldLoad> worlds,
        ToIntFunction<LiveGauges.WorldLoad> field) {
      worlds.forEach(
          (bucket, load) -> sample(name, Labels.of("world", bucket), field.applyAsInt(load)));
    }

    void pings(PingHistogram.Snapshot pings) {
      var name = "thestorm_player_ping_milliseconds";
      header(name, "histogram", "Online human pings sampled every 15 seconds, in ms.");
      for (var i = 0; i < PingHistogram.BOUNDS.size(); i++) {
        sample(
            name + "_bucket",
            Labels.of("le", Long.toString(PingHistogram.BOUNDS.get(i))),
            pings.cumulative().get(i));
      }
      sample(name + "_bucket", Labels.of("le", "+Inf"), pings.count());
      sample(name + "_sum", Labels.NONE, pings.sum());
      sample(name + "_count", Labels.NONE, pings.count());
    }

    private void tickDurations(TickDurationHistogram.Snapshot ticks) {
      var name = "thestorm_tick_duration_seconds";
      header(name, "histogram", "Duration of completed Paper ticks in seconds.");
      for (int i = 0; i < TickDurationHistogram.BOUNDS_MS.size(); i++) {
        var ceiling = Double.toString(TickDurationHistogram.BOUNDS_MS.get(i) / 1_000.0);
        sample(name + "_bucket", Labels.of("le", ceiling), ticks.cumulative().get(i));
      }
      sample(name + "_bucket", Labels.of("le", "+Inf"), ticks.count());
      sample(name + "_sum", Labels.NONE, ticks.sumSeconds());
      sample(name + "_count", Labels.NONE, ticks.count());
    }

    void jvm() {
      var heap = ManagementFactory.getMemoryMXBean().getHeapMemoryUsage();
      gauge("thestorm_jvm_heap_used_bytes", "JVM heap in use.", heap.getUsed());
      gauge(
          "thestorm_jvm_heap_max_bytes",
          "JVM maximum heap.",
          heap.getMax() < 0 ? heap.getCommitted() : heap.getMax());
      gauge(
          "thestorm_jvm_threads",
          "Live JVM threads.",
          ManagementFactory.getThreadMXBean().getThreadCount());
      var collectors = new ArrayList<>(ManagementFactory.getGarbageCollectorMXBeans());
      collectors.sort(Comparator.comparing(GarbageCollectorMXBean::getName));
      header("thestorm_jvm_gc_collections_total", "counter", "Garbage collections.");
      for (var collector : collectors) {
        sample(
            "thestorm_jvm_gc_collections_total",
            Labels.of("gc", collector.getName()),
            Math.max(0L, collector.getCollectionCount()));
      }
      header("thestorm_jvm_gc_seconds_total", "counter", "Time spent in garbage collection.");
      for (var collector : collectors) {
        sample(
            "thestorm_jvm_gc_seconds_total",
            Labels.of("gc", collector.getName()),
            Math.max(0L, collector.getCollectionTime()) / 1000.0);
      }
    }

    void counter(GameMetrics.Counter counter) {
      header(counter.name(), "counter", counter.help());
      var series = new TreeMap<String, Map.Entry<List<String>, Long>>();
      counter
          .values()
          .forEach((labels, value) -> series.put(labels.toString(), Map.entry(labels, value)));
      for (var entry : series.values()) {
        sample(counter.name(), new Labels(counter.labelNames(), entry.getKey()), entry.getValue());
      }
    }

    private void gauge(String name, String help, double value) {
      header(name, "gauge", help);
      sample(name, Labels.NONE, value);
    }

    private void gauge(String name, String help, long value) {
      header(name, "gauge", help);
      sample(name, Labels.NONE, value);
    }

    private void header(String name, String type, String help) {
      out.append("# HELP ").append(name).append(' ').append(escapeHelp(help)).append('\n');
      out.append("# TYPE ").append(name).append(' ').append(type).append('\n');
    }

    private void sample(String name, Labels labels, double value) {
      line(name, labels, number(value));
    }

    private void sample(String name, Labels labels, long value) {
      line(name, labels, Long.toString(value));
    }

    private void line(String name, Labels labels, String value) {
      out.append(name);
      if (!labels.names().isEmpty()) {
        out.append('{');
        for (var i = 0; i < labels.names().size(); i++) {
          if (i > 0) {
            out.append(',');
          }
          out.append(labels.names().get(i))
              .append("=\"")
              .append(escapeLabel(labels.values().get(i)))
              .append('"');
        }
        out.append('}');
      }
      out.append(' ').append(value).append('\n');
    }

    @Override
    public String toString() {
      return out.toString();
    }
  }

  private static String number(double value) {
    if (value == Math.rint(value) && Math.abs(value) < 1e15) {
      return Long.toString((long) value);
    }
    return Double.toString(value);
  }

  private static String escapeLabel(String value) {
    return value.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n");
  }

  private static String escapeHelp(String value) {
    return value.replace("\\", "\\\\").replace("\n", "\\n");
  }
}
