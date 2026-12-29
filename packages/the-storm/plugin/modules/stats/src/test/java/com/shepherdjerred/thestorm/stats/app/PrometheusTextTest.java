package com.shepherdjerred.thestorm.stats.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.flags.FlagsClient;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.safety.StageTwoOutcomes;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** The endpoint body is valid Prometheus text with the contract's names. */
final class PrometheusTextTest {

  private static final Instant AT = Instant.parse("2026-12-16T18:00:00Z");

  @Test
  void rendersGaugesHistogramJvmAndRegisteredCounters() {
    var metrics = new GameMetrics();
    metrics.counter("thestorm_player_kicks_total", "Kicks.", List.of("cause")).increment("timeout");
    var pings = new PingHistogram();
    pings.observe(40);
    pings.observe(15_000);
    var ticks = new TickDurationHistogram();
    ticks.observe(50);
    ticks.observe(100);
    ticks.observe(1_100);
    var gauges =
        new LiveGauges(
            AT,
            19.98,
            20.0,
            20.0,
            12.5,
            9.0,
            31.25,
            62.0,
            3,
            1,
            20,
            15_000,
            Map.of("frontier", new LiveGauges.WorldLoad(2, 900, 1500, 20)),
            2,
            12,
            122,
            26,
            2,
            1,
            ticks.snapshot(),
            2_500_000_000L);
    ticks.observe(10);

    var body =
        PrometheusText.render(
            new PrometheusText.Sources(gauges, pings.snapshot(), metrics), AT.plusSeconds(4));

    assertThat(body.lines())
        .contains(
            "# TYPE thestorm_tps gauge",
            "thestorm_tps{window=\"1m\"} 19.98",
            "thestorm_mspt_milliseconds{stat=\"p95\"} 31.25",
            "thestorm_health_sample_age_seconds 4",
            "thestorm_players_online 3",
            "thestorm_voice_connected_players 2",
            "thestorm_voice_active_groups 1",
            "thestorm_world_loaded_chunks{world=\"frontier\"} 900",
            "thestorm_world_tickable_block_entities{world=\"frontier\"} 20",
            "# TYPE thestorm_tick_duration_seconds histogram",
            "thestorm_tick_duration_seconds_bucket{le=\"0.025\"} 0",
            "thestorm_tick_duration_seconds_bucket{le=\"0.05\"} 1",
            "thestorm_tick_duration_seconds_bucket{le=\"0.1\"} 2",
            "thestorm_tick_duration_seconds_bucket{le=\"+Inf\"} 3",
            "thestorm_tick_duration_seconds_count 3",
            "thestorm_tick_duration_seconds_sum 1.25",
            "# TYPE thestorm_main_thread_cpu_seconds_total counter",
            "thestorm_main_thread_cpu_seconds_total 2.5",
            "thestorm_simulation_level 2",
            "thestorm_simulation_distance 12",
            "thestorm_monster_spawn_limit 122",
            "thestorm_animal_spawn_limit 26",
            "# TYPE thestorm_player_ping_milliseconds histogram",
            "thestorm_player_ping_milliseconds_bucket{le=\"50\"} 1",
            "thestorm_player_ping_milliseconds_bucket{le=\"10000\"} 1",
            "thestorm_player_ping_milliseconds_bucket{le=\"30000\"} 2",
            "thestorm_player_ping_milliseconds_bucket{le=\"+Inf\"} 2",
            "thestorm_player_ping_milliseconds_count 2",
            "thestorm_player_ping_milliseconds_sum 15040",
            "# TYPE thestorm_player_kicks_total counter",
            "thestorm_player_kicks_total{cause=\"timeout\"} 1");
    assertThat(body).contains("thestorm_jvm_heap_used_bytes ", "thestorm_jvm_threads ");
  }

  @Test
  void rendersFlagsFailureAndStageTwoCountersFromTheSharedRegistry() {
    var metrics = new GameMetrics();
    FlagsClient.failures(metrics).increment("timeout", "first");
    FlagsClient.failures(metrics).increment("http_5xx", "retry");
    StageTwoOutcomes.counter(metrics).increment("block", "hate");
    StageTwoOutcomes.counter(metrics).increment("review", "harassment");

    var body =
        PrometheusText.render(
            new PrometheusText.Sources(null, new PingHistogram().snapshot(), metrics), AT);

    assertThat(body.lines())
        .contains(
            "# HELP thestorm_flags_evaluation_failures_total Failed Flags evaluation attempts by"
                + " reason and attempt (first or retry).",
            "# TYPE thestorm_flags_evaluation_failures_total counter",
            "thestorm_flags_evaluation_failures_total{reason=\"timeout\",attempt=\"first\"} 1",
            "thestorm_flags_evaluation_failures_total{reason=\"http_5xx\",attempt=\"retry\"} 1",
            "# HELP thestorm_safety_stage_two_total Delivered-chat Stage-2 moderation outcomes by"
                + " decision and category.",
            "# TYPE thestorm_safety_stage_two_total counter",
            "thestorm_safety_stage_two_total{decision=\"block\",category=\"hate\"} 1",
            "thestorm_safety_stage_two_total{decision=\"review\",category=\"harassment\"} 1");
  }

  @Test
  void beforeTheFirstSampleOnlyTheAlwaysAvailableSeriesAppear() {
    var body =
        PrometheusText.render(
            new PrometheusText.Sources(null, new PingHistogram().snapshot(), new GameMetrics()),
            AT);

    assertThat(body).doesNotContain("thestorm_tps").contains("thestorm_jvm_heap_used_bytes");
  }
}
