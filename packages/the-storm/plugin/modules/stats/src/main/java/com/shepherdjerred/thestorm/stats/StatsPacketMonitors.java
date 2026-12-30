package com.shepherdjerred.thestorm.stats;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.essentials.app.ConnectionLatency;
import com.shepherdjerred.thestorm.stats.adapter.grim.ConnectionFunnelListener;
import com.shepherdjerred.thestorm.stats.adapter.grim.ConnectionTraceListener;
import com.shepherdjerred.thestorm.stats.adapter.grim.MoveAnomalyListener;
import com.shepherdjerred.thestorm.stats.adapter.grim.MovementFindings;
import com.shepherdjerred.thestorm.stats.adapter.paper.KickExemptionListener.KickHandling;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.domain.ConnectionFunnel;
import java.util.List;

/** Loaded only when GrimAC and its bundled PacketEvents API are available. */
final class StatsPacketMonitors {
  private StatsPacketMonitors() {}

  static Runnable register(ModuleContext context, StatsService service, KickHandling handling) {
    var connections = service.enableConnectionDiagnostics();
    context.services().provide(ConnectionLatency.class, connections);
    var unsubscribe =
        List.of(
            ConnectionTraceListener.register(connections, context.logger()),
            ConnectionFunnelListener.register(
                new ConnectionFunnel(context.time()), service, context.logger()),
            MoveAnomalyListener.register(
                handling.evidence()::fingerprint,
                handling.evidence()::recordMoveAnomaly,
                context.logger(),
                player -> handling.joinGrace().tryRecover(player, context.time().instant())),
            MovementFindings.register(
                context.plugin(), handling.exemptions(), context.time(), context.logger()));
    return () -> unsubscribe.forEach(Runnable::run);
  }
}
