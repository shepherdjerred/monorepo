package com.shepherdjerred.thestorm.stats.adapter.grim;

import ac.grim.grimac.shaded.packetevents.PacketEvents;
import ac.grim.grimac.shaded.packetevents.event.PacketListenerAbstract;
import ac.grim.grimac.shaded.packetevents.event.PacketListenerPriority;
import ac.grim.grimac.shaded.packetevents.event.PacketReceiveEvent;
import ac.grim.grimac.shaded.packetevents.event.UserDisconnectEvent;
import ac.grim.grimac.shaded.packetevents.protocol.ConnectionState;
import ac.grim.grimac.shaded.packetevents.protocol.packettype.PacketType;
import ac.grim.grimac.shaded.packetevents.protocol.player.User;
import ac.grim.grimac.shaded.packetevents.wrapper.play.client.WrapperPlayClientPlayerFlying;
import ac.grim.grimac.shaded.packetevents.wrapper.play.client.WrapperPlayClientVehicleMove;
import com.shepherdjerred.thestorm.stats.domain.MovePacketGuard;
import java.time.Duration;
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
 * GrimAC/PacketEvents listener that explains "Invalid move player packet received" kicks. It
 * mirrors the server's move-packet rules in {@link MovePacketGuard} and, when a client breaks one,
 * logs the decoded values with the client's brand and mod channels before the server disconnects
 * it.
 *
 * <p>During join grace it can discard one surplus finite position update before Paper handles it.
 * Runs on network threads using a thread-safe recovery budget and evidence sink. Each connection's
 * packets arrive on one thread, so a connection's guard is not shared.
 */
public final class MoveAnomalyListener extends PacketListenerAbstract {

  /** Anomalies logged per connection; the server kicks on the first, so more are rare. */
  private static final int MAX_LOGGED_PER_CONNECTION = 5;

  private final Function<UUID, String> clientFingerprint;
  private final BiConsumer<UUID, String> anomalySink;
  private final Logger logger;
  private final Function<UUID, Optional<Duration>> tryRecover;
  private final Map<User, Connection> connections = new ConcurrentHashMap<>();
  private final AtomicBoolean warnedDecodeFailure = new AtomicBoolean();

  MoveAnomalyListener(
      Function<UUID, String> clientFingerprint,
      BiConsumer<UUID, String> anomalySink,
      Logger logger,
      Function<UUID, Optional<Duration>> tryRecover) {
    super(PacketListenerPriority.HIGHEST);
    this.clientFingerprint = Objects.requireNonNull(clientFingerprint, "clientFingerprint");
    this.anomalySink = Objects.requireNonNull(anomalySink, "anomalySink");
    this.logger = Objects.requireNonNull(logger, "logger");
    this.tryRecover = Objects.requireNonNull(tryRecover, "tryRecover");
  }

  /**
   * Registers the diagnostic. {@code clientFingerprint} describes a player's brand and channels;
   * {@code anomalySink} receives each logged anomaly's description. {@code tryRecover} claims the
   * join's shared recovery and returns the time since join if granted.
   */
  public static Runnable register(
      Function<UUID, String> clientFingerprint,
      BiConsumer<UUID, String> anomalySink,
      Logger logger,
      Function<UUID, Optional<Duration>> tryRecover) {
    var events = PacketEvents.getAPI().getEventManager();
    var listener =
        events.registerListener(
            new MoveAnomalyListener(clientFingerprint, anomalySink, logger, tryRecover));
    return () -> events.unregisterListener(listener);
  }

  @Override
  public void onPacketReceive(PacketReceiveEvent event) {
    // A packet another listener cancelled never reaches the server's rules.
    if (event.isCancelled() || event.getConnectionState() != ConnectionState.PLAY) {
      return;
    }
    var user = event.getUser();
    if (user == null) {
      return;
    }
    var uuid = user.getUUID();
    if (uuid == null) {
      return;
    }
    try {
      handle(event, user, uuid);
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
    if (user != null) {
      connections.remove(user);
    }
  }

  private void handle(PacketReceiveEvent event, User user, UUID uuid) {
    var type = event.getPacketType();
    if (type == PacketType.Play.Client.CLIENT_TICK_END) {
      connection(user).guard.onTickEnd();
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
      handleMove(event, user, uuid, move);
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
      var connection = connection(user);
      report(connection, uuid, connection.guard.onVehicleMove(move));
    }
  }

  void handleMove(PacketReceiveEvent event, User user, UUID uuid, MovePacketGuard.Move move) {
    var connection = connection(user);
    var anomaly = connection.guard.onMove(move);
    if (anomaly.filter(MoveAnomalyListener::isRecoverable).isPresent()) {
      var recovered = tryRecover.apply(uuid);
      if (recovered.isPresent()) {
        event.setCancelled(true);
        logger.info(
            "join-movement-recovered uuid={} cause=duplicate_position_in_tick elapsedMs={}",
            uuid,
            recovered.orElseThrow().toMillis());
        return;
      }
    }
    report(connection, uuid, anomaly);
  }

  private static boolean isRecoverable(MovePacketGuard.Anomaly anomaly) {
    var move = anomaly.move();
    return anomaly.kind() == MovePacketGuard.Kind.DUPLICATE_POSITION_IN_TICK
        && anomaly.positionsThisTick() == 2
        && Double.isFinite(move.x())
        && Double.isFinite(move.y())
        && Double.isFinite(move.z());
  }

  private void report(Connection connection, UUID uuid, Optional<MovePacketGuard.Anomaly> anomaly) {
    if (anomaly.isEmpty()) {
      return;
    }
    connection.logged++;
    if (connection.logged > MAX_LOGGED_PER_CONNECTION) {
      return;
    }
    var description = anomaly.orElseThrow().describe();
    logger.warn(
        "move-anomaly uuid={} {} client={}", uuid, description, clientFingerprint.apply(uuid));
    anomalySink.accept(uuid, description);
  }

  private Connection connection(User user) {
    return connections.computeIfAbsent(user, ignored -> new Connection());
  }

  private static final class Connection {
    private final MovePacketGuard guard = new MovePacketGuard();
    private int logged;
  }
}
