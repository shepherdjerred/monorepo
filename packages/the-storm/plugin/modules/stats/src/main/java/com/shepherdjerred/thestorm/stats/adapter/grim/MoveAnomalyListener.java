package com.shepherdjerred.thestorm.stats.adapter.grim;

import ac.grim.grimac.shaded.packetevents.PacketEvents;
import ac.grim.grimac.shaded.packetevents.event.PacketListenerAbstract;
import ac.grim.grimac.shaded.packetevents.event.PacketListenerPriority;
import ac.grim.grimac.shaded.packetevents.event.PacketReceiveEvent;
import ac.grim.grimac.shaded.packetevents.event.UserDisconnectEvent;
import ac.grim.grimac.shaded.packetevents.protocol.ConnectionState;
import ac.grim.grimac.shaded.packetevents.protocol.packettype.PacketType;
import ac.grim.grimac.shaded.packetevents.wrapper.play.client.WrapperPlayClientPlayerFlying;
import ac.grim.grimac.shaded.packetevents.wrapper.play.client.WrapperPlayClientVehicleMove;
import com.shepherdjerred.thestorm.stats.domain.MovePacketGuard;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BiConsumer;
import java.util.function.Function;
import org.slf4j.Logger;

/**
 * Read-only GrimAC/PacketEvents listener that explains "Invalid move player packet received" kicks.
 * It mirrors the server's move-packet rules in {@link MovePacketGuard} and, when a client breaks
 * one, logs the decoded values with the client's brand and mod channels before the server
 * disconnects it.
 *
 * <p>Runs on network threads: it only decodes packets, logs, and hands a summary to a thread-safe
 * sink. Each connection's packets arrive on one thread, so a connection's guard is not shared.
 */
public final class MoveAnomalyListener extends PacketListenerAbstract {

  /** Anomalies logged per connection; the server kicks on the first, so more are rare. */
  private static final int MAX_LOGGED_PER_CONNECTION = 5;

  private final Function<UUID, String> clientFingerprint;
  private final BiConsumer<UUID, String> anomalySink;
  private final Logger logger;
  private final Map<UUID, Connection> connections = new ConcurrentHashMap<>();
  private final AtomicBoolean warnedDecodeFailure = new AtomicBoolean();

  MoveAnomalyListener(
      Function<UUID, String> clientFingerprint,
      BiConsumer<UUID, String> anomalySink,
      Logger logger) {
    super(PacketListenerPriority.MONITOR);
    this.clientFingerprint = Objects.requireNonNull(clientFingerprint, "clientFingerprint");
    this.anomalySink = Objects.requireNonNull(anomalySink, "anomalySink");
    this.logger = Objects.requireNonNull(logger, "logger");
  }

  /**
   * Registers the diagnostic. {@code clientFingerprint} describes a player's brand and channels;
   * {@code anomalySink} receives each logged anomaly's description.
   */
  public static Runnable register(
      Function<UUID, String> clientFingerprint,
      BiConsumer<UUID, String> anomalySink,
      Logger logger) {
    var events = PacketEvents.getAPI().getEventManager();
    var listener =
        events.registerListener(new MoveAnomalyListener(clientFingerprint, anomalySink, logger));
    return () -> events.unregisterListener(listener);
  }

  @Override
  public void onPacketReceive(PacketReceiveEvent event) {
    // A packet another listener cancelled never reaches the server's rules.
    if (event.isCancelled() || event.getConnectionState() != ConnectionState.PLAY) {
      return;
    }
    var user = event.getUser();
    var uuid = user == null ? null : user.getUUID();
    if (uuid == null) {
      return;
    }
    try {
      handle(event, uuid);
    } catch (RuntimeException failure) {
      if (warnedDecodeFailure.compareAndSet(false, true)) {
        logger.warn(
            "Move diagnostic skipped malformed packet {}; further decode warnings suppressed",
            event.getPacketType().getName(),
            failure);
      }
    }
  }

  @Override
  public void onUserDisconnect(UserDisconnectEvent event) {
    var user = event.getUser();
    var uuid = user == null ? null : user.getUUID();
    if (uuid != null) {
      connections.remove(uuid);
    }
  }

  private void handle(PacketReceiveEvent event, UUID uuid) {
    var type = event.getPacketType();
    if (type == PacketType.Play.Client.CLIENT_TICK_END) {
      connection(uuid).guard.onTickEnd();
      return;
    }
    if (WrapperPlayClientPlayerFlying.isFlying(type)) {
      var packet = new WrapperPlayClientPlayerFlying(event);
      var location = packet.getLocation();
      var move =
          new MovePacketGuard.Move(
              type.getName(),
              packet.hasPositionChanged(),
              packet.hasRotationChanged(),
              location.getX(),
              location.getY(),
              location.getZ(),
              location.getYaw(),
              location.getPitch(),
              packet.isOnGround());
      report(uuid, connection(uuid).guard.onMove(move));
      return;
    }
    if (type == PacketType.Play.Client.VEHICLE_MOVE) {
      var packet = new WrapperPlayClientVehicleMove(event);
      var position = packet.getPosition();
      var move =
          new MovePacketGuard.Move(
              type.getName(),
              true,
              true,
              position.getX(),
              position.getY(),
              position.getZ(),
              packet.getYaw(),
              packet.getPitch(),
              false);
      report(uuid, connection(uuid).guard.onVehicleMove(move));
    }
  }

  private void report(UUID uuid, Optional<MovePacketGuard.Anomaly> anomaly) {
    if (anomaly.isEmpty()) {
      return;
    }
    var connection = connection(uuid);
    connection.logged++;
    if (connection.logged > MAX_LOGGED_PER_CONNECTION) {
      return;
    }
    var description = anomaly.orElseThrow().describe();
    logger.warn(
        "move-anomaly uuid={} {} client={}", uuid, description, clientFingerprint.apply(uuid));
    anomalySink.accept(uuid, description);
  }

  private Connection connection(UUID uuid) {
    return connections.computeIfAbsent(uuid, ignored -> new Connection());
  }

  private static final class Connection {
    private final MovePacketGuard guard = new MovePacketGuard();
    private int logged;
  }
}
