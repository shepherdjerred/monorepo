package com.shepherdjerred.thestorm.stats;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.essentials.app.ConnectionLatency;
import com.shepherdjerred.thestorm.stats.adapter.grim.ConnectionFunnelListener;
import com.shepherdjerred.thestorm.stats.adapter.grim.ConnectionTraceListener;
import com.shepherdjerred.thestorm.stats.adapter.grim.MoveAnomalyListener;
import com.shepherdjerred.thestorm.stats.adapter.grim.MovementFindings;
import com.shepherdjerred.thestorm.stats.adapter.paper.KickEvidenceTracker;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.domain.ConnectionFunnel;
import com.shepherdjerred.thestorm.stats.domain.KickExemptions;
import java.util.List;

/** Loaded only when GrimAC and its bundled PacketEvents API are available. */
final class StatsPacketMonitors {
  private StatsPacketMonitors() {}

  static Runnable register(
      ModuleContext context,
      StatsService service,
      KickEvidenceTracker kickEvidence,
      KickExemptions kickPolicy) {
    var connections = service.enableConnectionDiagnostics();
    context.services().provide(ConnectionLatency.class, connections);
    var unsubscribe =
        List.of(
            ConnectionTraceListener.register(connections, context.logger()),
            ConnectionFunnelListener.register(
                new ConnectionFunnel(context.time()), service, context.logger()),
            MoveAnomalyListener.register(
                kickEvidence::fingerprint, kickEvidence::recordMoveAnomaly, context.logger()),
            MovementFindings.register(
                context.plugin(), kickPolicy, context.time(), context.logger()));
    return () -> unsubscribe.forEach(Runnable::run);
  }
}
