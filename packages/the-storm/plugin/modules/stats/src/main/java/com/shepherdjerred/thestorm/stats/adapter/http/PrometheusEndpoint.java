package com.shepherdjerred.thestorm.stats.adapter.http;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.stats.adapter.paper.MetricsSampler;
import com.shepherdjerred.thestorm.stats.adapter.paper.PerformanceListener;
import com.shepherdjerred.thestorm.stats.adapter.paper.ServerHealthSampler;
import com.shepherdjerred.thestorm.stats.app.PingHistogram;
import com.shepherdjerred.thestorm.stats.app.PrometheusText;
import com.shepherdjerred.thestorm.stats.app.TickDurationHistogram;
import java.net.InetSocketAddress;
import java.time.Duration;
import java.util.Optional;
import org.bukkit.event.HandlerList;

/** Starts and stops the main-thread sources and their optional Prometheus endpoint together. */
public final class PrometheusEndpoint {

  private static final Duration SAMPLE_INTERVAL = Duration.ofSeconds(15);

  private PrometheusEndpoint() {}

  public static Runnable start(
      ModuleContext context,
      ServerHealthSampler healthSampler,
      GameMetrics metrics,
      Optional<InetSocketAddress> bindAddress) {
    var pings = new PingHistogram();
    var ticks = new TickDurationHistogram();
    var sampler = MetricsSampler.create(context, healthSampler, pings, ticks);
    sampler.sample();
    var sampleTask =
        context.scheduler().repeatOnMainThread(SAMPLE_INTERVAL, SAMPLE_INTERVAL, sampler::sample);
    var endpoint =
        bindAddress.map(address -> {
          var started =
              MetricsServer.start(
                  address,
                  PrometheusText.CONTENT_TYPE,
                  () ->
                      PrometheusText.render(
                          new PrometheusText.Sources(sampler.latest(), pings.snapshot(), metrics),
                          context.time().instant()));
          context.logger().info("Prometheus metrics served on {}", address);
          return started;
        });
    var performance =
        endpoint.map(ignored -> {
          var listener = new PerformanceListener(ticks, metrics);
          context
              .plugin()
              .getServer()
              .getPluginManager()
              .registerEvents(listener, context.plugin());
          return listener;
        });
    return () -> {
      endpoint.ifPresent(MetricsServer::close);
      sampleTask.cancel();
      performance.ifPresent(HandlerList::unregisterAll);
    };
  }
}
