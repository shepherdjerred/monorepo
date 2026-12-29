package com.shepherdjerred.thestorm.stats.adapter.grim;

import ac.grim.grimac.shaded.packetevents.PacketEvents;
import ac.grim.grimac.shaded.packetevents.event.PacketListenerAbstract;
import ac.grim.grimac.shaded.packetevents.event.PacketListenerPriority;
import ac.grim.grimac.shaded.packetevents.event.PacketReceiveEvent;
import ac.grim.grimac.shaded.packetevents.event.PacketSendEvent;
import ac.grim.grimac.shaded.packetevents.event.ProtocolPacketEvent;
import ac.grim.grimac.shaded.packetevents.netty.buffer.ByteBufHelper;
import ac.grim.grimac.shaded.packetevents.protocol.ConnectionState;
import ac.grim.grimac.shaded.packetevents.protocol.packettype.PacketType;
import ac.grim.grimac.shaded.packetevents.wrapper.play.client.WrapperPlayClientKeepAlive;
import ac.grim.grimac.shaded.packetevents.wrapper.play.server.WrapperPlayServerKeepAlive;
import com.shepherdjerred.thestorm.stats.app.ConnectionDiagnostics;
import com.shepherdjerred.thestorm.stats.app.ConnectionTrace;
import java.util.concurrent.atomic.AtomicBoolean;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;

/** Counts game payload bytes before compression. Only keepalive packets require decoding. */
public final class ConnectionTraceListener extends PacketListenerAbstract {
  private final ConnectionDiagnostics connections;
  private final Logger logger;
  private final AtomicBoolean warned = new AtomicBoolean();

  private ConnectionTraceListener(ConnectionDiagnostics connections, Logger logger) {
    super(PacketListenerPriority.MONITOR);
    this.connections = connections;
    this.logger = logger;
  }

  public static Runnable register(ConnectionDiagnostics connections, Logger logger) {
    var events = PacketEvents.getAPI().getEventManager();
    var listener = events.registerListener(new ConnectionTraceListener(connections, logger));
    return () -> events.unregisterListener(listener);
  }

  @Override
  public void onPacketSend(PacketSendEvent event) {
    var trace = trace(event);
    if (trace == null) return;
    try {
      int bytes = ByteBufHelper.readableBytes(event.getByteBuf());
      var type = event.getPacketType();
      trace.sent(
          bytes,
          type == PacketType.Play.Server.CHUNK_DATA,
          type == PacketType.Play.Server.KEEP_ALIVE
              ? new WrapperPlayServerKeepAlive(event).getId()
              : null);
    } catch (IndexOutOfBoundsException | IllegalArgumentException | IllegalStateException failure) {
      warn(failure);
    }
  }

  @Override
  public void onPacketReceive(PacketReceiveEvent event) {
    var trace = trace(event);
    if (trace == null) return;
    try {
      int bytes = ByteBufHelper.readableBytes(event.getByteBuf());
      trace.received(
          bytes,
          event.getPacketType() == PacketType.Play.Client.KEEP_ALIVE
              ? new WrapperPlayClientKeepAlive(event).getId()
              : null);
    } catch (IndexOutOfBoundsException | IllegalArgumentException | IllegalStateException failure) {
      warn(failure);
    }
  }

  private @Nullable ConnectionTrace trace(ProtocolPacketEvent event) {
    if (event.isCancelled() || event.getConnectionState() != ConnectionState.PLAY) return null;
    var user = event.getUser();
    var id = user == null ? null : user.getUUID();
    return id == null ? null : connections.trace(id);
  }

  private void warn(RuntimeException failure) {
    if (warned.compareAndSet(false, true)) {
      logger.warn(
          "Connection diagnostics skipped a packet ({})", failure.getClass().getSimpleName());
    }
  }
}
