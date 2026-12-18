package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.moderation.StaffWarningAlerts;
import com.shepherdjerred.thestorm.core.module.Services;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;

/**
 * Tells the owner about each staff warning through {@link StaffWarningAlerts}, which the discord
 * module provides. Best effort: the warning is already recorded and shown, so a missing or failed
 * alert is logged and counted, never reported as a failed warning.
 */
final class WarningAlerts {

  static final String METRIC = "thestorm_warning_owner_alerts_total";

  private final PaperRuntime runtime;
  private final Services services;
  private final GameMetrics.Counter outcomes;

  WarningAlerts(PaperRuntime runtime, Services services) {
    this.runtime = runtime;
    this.services = services;
    this.outcomes =
        services
            .require(GameMetrics.class)
            .counter(
                METRIC,
                "Owner alerts for staff warnings by outcome: sent, failed or unavailable.",
                List.of("outcome"));
  }

  /** Sends {@code alert} to the owner, if anything can. Never throws. */
  void send(StaffWarningAlerts.Alert alert) {
    var alerts = services.find(StaffWarningAlerts.class);
    if (alerts.isEmpty()) {
      outcomes.increment("unavailable");
      runtime
          .logger()
          .info(Component.text("essentials: no owner alert for a warning; Discord is not running"));
      return;
    }
    CompletableFuture<Void> sent;
    try {
      sent = alerts.orElseThrow().warned(alert);
    } catch (RuntimeException failure) {
      sent = CompletableFuture.failedFuture(failure);
    }
    var _ =
        sent.whenComplete((done, failure) -> {
          if (failure == null) {
            outcomes.increment("sent");
            return;
          }
          outcomes.increment("failed");
          runtime.report("telling the owner about a warning for " + alert.target(), failure);
        });
  }
}
