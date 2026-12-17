package com.shepherdjerred.thestorm.stats.adapter.grim;

import ac.grim.grimac.shaded.kyori.adventure.text.Component;
import ac.grim.grimac.shaded.kyori.adventure.text.serializer.gson.GsonComponentSerializer;
import ac.grim.grimac.shaded.packetevents.PacketEvents;
import ac.grim.grimac.shaded.packetevents.event.PacketListenerAbstract;
import ac.grim.grimac.shaded.packetevents.event.PacketListenerPriority;
import ac.grim.grimac.shaded.packetevents.event.PacketReceiveEvent;
import ac.grim.grimac.shaded.packetevents.event.PacketSendEvent;
import ac.grim.grimac.shaded.packetevents.event.UserDisconnectEvent;
import ac.grim.grimac.shaded.packetevents.protocol.ConnectionState;
import ac.grim.grimac.shaded.packetevents.protocol.packettype.PacketType;
import ac.grim.grimac.shaded.packetevents.protocol.player.User;
import ac.grim.grimac.shaded.packetevents.wrapper.configuration.server.WrapperConfigServerDisconnect;
import ac.grim.grimac.shaded.packetevents.wrapper.handshaking.client.WrapperHandshakingClientHandshake;
import ac.grim.grimac.shaded.packetevents.wrapper.handshaking.client.WrapperHandshakingClientHandshake.ConnectionIntention;
import ac.grim.grimac.shaded.packetevents.wrapper.login.client.WrapperLoginClientLoginStart;
import ac.grim.grimac.shaded.packetevents.wrapper.login.server.WrapperLoginServerDisconnect;
import ac.grim.grimac.shaded.packetevents.wrapper.login.server.WrapperLoginServerLoginSuccess;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.domain.BounceCategory;
import com.shepherdjerred.thestorm.stats.domain.ConnectionFunnel;
import com.shepherdjerred.thestorm.stats.domain.ConnectionFunnel.ConnectionDrop;
import com.shepherdjerred.thestorm.stats.domain.ConnectionFunnel.DropClassification;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicBoolean;
import net.kyori.adventure.text.TranslatableComponent;
import net.kyori.adventure.text.flattener.ComponentFlattener;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;

/**
 * Read-only GrimAC/PacketEvents listener that feeds pre-play handshake, login, and configuration
 * transitions into {@link ConnectionFunnel} for structured logging and configuration-drop bounces.
 */
public final class ConnectionFunnelListener extends PacketListenerAbstract {

  private static final PlainTextComponentSerializer PLAIN_WITH_KEYS =
      PlainTextComponentSerializer.builder()
          .flattener(
              ComponentFlattener.basic().toBuilder()
                  .mapper(
                      TranslatableComponent.class,
                      translatable -> {
                        var fallback = translatable.fallback();
                        return fallback != null ? fallback : translatable.key();
                      })
                  .build())
          .build();

  private final ConnectionFunnel funnel;
  private final StatsService service;
  private final Logger logger;
  private final AtomicBoolean warnedDecodeFailure = new AtomicBoolean();

  ConnectionFunnelListener(ConnectionFunnel funnel, StatsService service, Logger logger) {
    super(PacketListenerPriority.MONITOR);
    this.funnel = Objects.requireNonNull(funnel, "funnel");
    this.service = Objects.requireNonNull(service, "service");
    this.logger = Objects.requireNonNull(logger, "logger");
  }

  public static Runnable register(ConnectionFunnel funnel, StatsService service, Logger logger) {
    var events = PacketEvents.getAPI().getEventManager();
    var listener = events.registerListener(new ConnectionFunnelListener(funnel, service, logger));
    return () -> events.unregisterListener(listener);
  }

  @Override
  public void onPacketReceive(PacketReceiveEvent event) {
    if (event.isCancelled()) {
      return;
    }
    var state = event.getConnectionState();
    if (state == ConnectionState.PLAY || state == ConnectionState.STATUS) {
      return;
    }
    var user = event.getUser();
    if (user == null) {
      return;
    }
    try {
      handleReceive(event, user);
    } catch (RuntimeException failure) {
      warnDecodeFailure("receive", event.getPacketType().getName(), failure);
    }
  }

  @Override
  public void onPacketSend(PacketSendEvent event) {
    if (event.isCancelled()) {
      return;
    }
    var state = event.getConnectionState();
    if (state == ConnectionState.PLAY || state == ConnectionState.STATUS) {
      return;
    }
    var user = event.getUser();
    if (user == null) {
      return;
    }
    try {
      handleSend(event, user);
    } catch (RuntimeException failure) {
      warnDecodeFailure("send", event.getPacketType().getName(), failure);
    }
  }

  @Override
  public void onUserDisconnect(UserDisconnectEvent event) {
    var user = event.getUser();
    if (user == null) {
      return;
    }
    funnel.onDisconnect(user).ifPresent(this::recordDrop);
  }

  private void handleReceive(PacketReceiveEvent event, User user) {
    var type = event.getPacketType();
    if (type == PacketType.Handshaking.Client.HANDSHAKE) {
      var packet = new WrapperHandshakingClientHandshake(event);
      var intention = packet.getIntention();
      boolean loginOrTransfer =
          intention == ConnectionIntention.LOGIN || intention == ConnectionIntention.TRANSFER;
      funnel.onHandshake(
          user, packet.getProtocolVersion(), packet.getServerAddress(), loginOrTransfer);
      return;
    }
    if (type == PacketType.Login.Client.LOGIN_START) {
      var packet = new WrapperLoginClientLoginStart(event);
      funnel.onLoginStart(user, packet.getUsername(), packet.getPlayerUUID().orElse(null));
      resolveClientVersion(user);
      return;
    }
    if (type == PacketType.Login.Client.ENCRYPTION_RESPONSE) {
      funnel.onEncryptionResponse(user);
      return;
    }
    if (type == PacketType.Login.Client.LOGIN_SUCCESS_ACK) {
      funnel.onLoginSuccessAck(user);
      resolveClientVersion(user);
      return;
    }
    if (type == PacketType.Configuration.Client.CONFIGURATION_END_ACK) {
      funnel.onConfigEndAck(user);
    }
  }

  private void handleSend(PacketSendEvent event, User user) {
    var type = event.getPacketType();
    if (type == PacketType.Login.Server.ENCRYPTION_REQUEST) {
      funnel.onEncryptionRequest(user);
      return;
    }
    if (type == PacketType.Login.Server.LOGIN_SUCCESS) {
      var packet = new WrapperLoginServerLoginSuccess(event);
      var profile = packet.getUserProfile();
      funnel.onLoginSuccess(
          user,
          profile == null ? null : profile.getUUID(),
          profile == null ? null : profile.getName());
      resolveClientVersion(user);
      return;
    }
    if (type == PacketType.Login.Server.DISCONNECT) {
      var packet = new WrapperLoginServerDisconnect(event);
      funnel.onServerDisconnect(user, extractReasonText(packet.getReason()));
      return;
    }
    if (type == PacketType.Configuration.Server.DISCONNECT) {
      var packet = new WrapperConfigServerDisconnect(event);
      funnel.onServerDisconnect(user, extractReasonText(packet.getReason()));
      return;
    }
    if (type instanceof PacketType.Configuration.Server) {
      resolveClientVersion(user);
      funnel.onConfigServerPacket(user, type.getName());
    }
  }

  private void resolveClientVersion(User user) {
    var clientVersion = user.getClientVersion();
    if (clientVersion != null && clientVersion.getProtocolVersion() > 0) {
      funnel.onClientVersionResolved(user, clientVersion.getProtocolVersion());
    }
  }

  private void recordDrop(ConnectionDrop drop) {
    logger.info("{}", ConnectionFunnel.formatLogLine(drop));
    if (drop.classification() != DropClassification.CONFIGURATION_DROP) {
      return;
    }
    var rawName = drop.identity().playerName();
    var playerName = rawName == null || rawName.isBlank() ? "Unknown" : rawName;
    service.recordBounce(
        new StatsService.BounceInput(
            drop.identity().playerUuid(),
            playerName,
            BounceCategory.CONFIG_DROP,
            ConnectionFunnel.formatConfigBounceReason(drop),
            drop.client().joinAddress(),
            null,
            null));
  }

  static String extractReasonText(@Nullable Component shadedReason) {
    if (shadedReason == null) {
      return "";
    }
    var json = GsonComponentSerializer.gson().serialize(shadedReason);
    var paperComponent =
        net.kyori.adventure.text.serializer.gson.GsonComponentSerializer.gson().deserialize(json);
    return PLAIN_WITH_KEYS.serialize(paperComponent);
  }

  private void warnDecodeFailure(String direction, String packetName, RuntimeException failure) {
    if (warnedDecodeFailure.compareAndSet(false, true)) {
      logger.warn(
          "Connection funnel skipped malformed {} packet {}; further decode warnings suppressed",
          direction,
          packetName,
          failure);
    }
  }
}
