package com.shepherdjerred.thestorm.stats.domain;

import java.nio.charset.StandardCharsets;
import java.time.InstantSource;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.jspecify.annotations.Nullable;

/**
 * Tracks in-flight Java/Bedrock connections from handshake through configuration so pre-play drops
 * are classified accurately without relying on proxy byte-count heuristics.
 */
public final class ConnectionFunnel {

  public static final int MAX_TRACKED_CONNECTIONS = 1024;
  private static final int MAX_HOST_LENGTH = 255;

  private final InstantSource time;
  private final int maxTracked;
  private final Map<Object, Attempt> active = new ConcurrentHashMap<>();

  public ConnectionFunnel(InstantSource time) {
    this(time, MAX_TRACKED_CONNECTIONS);
  }

  ConnectionFunnel(InstantSource time, int maxTracked) {
    if (maxTracked <= 0) {
      throw new IllegalArgumentException("maxTracked must be positive");
    }
    this.time = Objects.requireNonNull(time, "time");
    this.maxTracked = maxTracked;
  }

  public enum Stage {
    HANDSHAKE,
    LOGIN_START,
    AWAITING_ENCRYPTION_RESPONSE,
    VERIFYING_SESSION,
    AWAITING_LOGIN_ACK,
    CONFIGURATION
  }

  public enum UuidKind {
    MOJANG_V4,
    OFFLINE_V3,
    ZERO,
    BEDROCK_FLOODGATE,
    OTHER,
    MISSING
  }

  public enum DropClassification {
    SERVER_DISCONNECT,
    CRACKED_NO_AUTH_RESPONSE,
    SCANNER_PROBE,
    CLIENT_ABORTED_PRE_AUTH,
    CLIENT_ABORTED_VERIFYING,
    CONFIGURATION_DROP
  }

  public record Identity(
      @Nullable String playerName, @Nullable UUID playerUuid, UuidKind uuidKind) {}

  public record ClientMeta(
      int protocolVersion, String clientVersion, @Nullable String joinAddress) {}

  public record ConfigTrace(int packetsSent, @Nullable String lastPacket) {}

  public record ConnectionDrop(
      DropClassification classification,
      Stage stage,
      Identity identity,
      ClientMeta client,
      long durationMs,
      ConfigTrace config,
      String reason) {}

  public int activeCount() {
    return active.size();
  }

  public void onHandshake(
      Object key, int protocolVersion, @Nullable String serverAddress, boolean loginOrTransfer) {
    Objects.requireNonNull(key, "key");
    if (!loginOrTransfer) {
      active.remove(key);
      return;
    }
    evictIfFull(key);
    var host = JoinAddresses.normalize(serverAddress);
    if (host != null && host.length() > MAX_HOST_LENGTH) {
      host = host.substring(0, MAX_HOST_LENGTH);
    }
    active.put(key, new Attempt(time.instant().toEpochMilli(), protocolVersion, host));
  }

  public void onClientVersionResolved(Object key, int protocolVersion) {
    if (protocolVersion <= 0) {
      return;
    }
    var attempt = active.get(key);
    if (attempt != null) {
      attempt.updateProtocolVersion(protocolVersion);
    }
  }

  public void onLoginStart(Object key, @Nullable String username, @Nullable UUID claimedUuid) {
    var attempt = active.get(key);
    if (attempt != null) {
      attempt.loginStart(username, claimedUuid);
    }
  }

  public void onEncryptionRequest(Object key) {
    var attempt = active.get(key);
    if (attempt != null) {
      attempt.advanceTo(Stage.AWAITING_ENCRYPTION_RESPONSE);
    }
  }

  public void onEncryptionResponse(Object key) {
    var attempt = active.get(key);
    if (attempt != null) {
      attempt.advanceTo(Stage.VERIFYING_SESSION);
    }
  }

  public void onLoginSuccess(
      Object key, @Nullable UUID authenticatedUuid, @Nullable String authenticatedName) {
    var attempt = active.get(key);
    if (attempt != null) {
      attempt.loginSuccess(authenticatedUuid, authenticatedName);
    }
  }

  public void onLoginSuccessAck(Object key) {
    var attempt = active.get(key);
    if (attempt != null) {
      attempt.advanceTo(Stage.CONFIGURATION);
    }
  }

  public void onConfigServerPacket(Object key, String packetName) {
    var attempt = active.get(key);
    if (attempt != null) {
      attempt.configPacketSent(packetName);
    }
  }

  public void onConfigEndAck(Object key) {
    active.remove(key);
  }

  public void onServerDisconnect(Object key, @Nullable String rawReason) {
    var attempt = active.get(key);
    if (attempt != null) {
      attempt.serverDisconnect(BounceClassifier.sanitizeReason(rawReason));
    }
  }

  public Optional<ConnectionDrop> onDisconnect(Object key) {
    var attempt = active.remove(key);
    if (attempt == null) {
      return Optional.empty();
    }
    return Optional.of(attempt.toDrop(time.instant().toEpochMilli()));
  }

  public static UUID offlineUuid(String username) {
    return UUID.nameUUIDFromBytes(("OfflinePlayer:" + username).getBytes(StandardCharsets.UTF_8));
  }

  public static UuidKind classifyUuid(@Nullable UUID uuid, @Nullable String username) {
    if (uuid == null) {
      return UuidKind.MISSING;
    }
    if (uuid.getMostSignificantBits() == 0L) {
      return uuid.getLeastSignificantBits() == 0L ? UuidKind.ZERO : UuidKind.BEDROCK_FLOODGATE;
    }
    if (username != null && !username.isBlank() && uuid.equals(offlineUuid(username))) {
      return UuidKind.OFFLINE_V3;
    }
    if (uuid.version() == 4) {
      return UuidKind.MOJANG_V4;
    }
    return UuidKind.OTHER;
  }

  public static DropClassification classifyDrop(
      Stage stage, UuidKind uuidKind, @Nullable String serverDisconnectReason) {
    if (serverDisconnectReason != null) {
      return DropClassification.SERVER_DISCONNECT;
    }
    return switch (stage) {
      case AWAITING_LOGIN_ACK, CONFIGURATION -> DropClassification.CONFIGURATION_DROP;
      case VERIFYING_SESSION -> DropClassification.CLIENT_ABORTED_VERIFYING;
      case AWAITING_ENCRYPTION_RESPONSE -> classifyEncryptionDrop(uuidKind);
      case HANDSHAKE, LOGIN_START -> DropClassification.CLIENT_ABORTED_PRE_AUTH;
    };
  }

  public static String formatLogLine(ConnectionDrop drop) {
    var id = drop.identity();
    var client = drop.client();
    var config = drop.config();
    var sb = new StringBuilder(192);
    sb.append("conn-drop classification=").append(drop.classification().name());
    sb.append(" stage=").append(drop.stage().name());
    sb.append(" player=").append(tokenOrDash(id.playerName()));
    sb.append(" uuid=").append(id.playerUuid() == null ? "-" : id.playerUuid().toString());
    sb.append(" uuidKind=").append(id.uuidKind().name());
    sb.append(" protocol=").append(client.protocolVersion());
    sb.append(" version=").append(tokenOrDash(client.clientVersion()));
    sb.append(" host=").append(tokenOrDash(client.joinAddress()));
    sb.append(" durationMs=").append(drop.durationMs());
    sb.append(" configPackets=").append(config.packetsSent());
    sb.append(" lastConfigPacket=").append(tokenOrDash(config.lastPacket()));
    sb.append(" reason=").append(quoteLogfmt(drop.reason()));
    return sb.toString();
  }

  public static String formatConfigBounceReason(ConnectionDrop drop) {
    var version = drop.client().clientVersion();
    var protocol = drop.client().protocolVersion();
    var lastPacket = drop.config().lastPacket();
    var raw =
        lastPacket == null
            ? String.format("Dropped in configuration (%s / protocol %d)", version, protocol)
            : String.format(
                "Dropped in configuration (%s / protocol %d, last=%s)",
                version, protocol, lastPacket);
    return BounceClassifier.sanitizeReason(raw);
  }

  private static DropClassification classifyEncryptionDrop(UuidKind uuidKind) {
    return switch (uuidKind) {
      case OFFLINE_V3 -> DropClassification.CRACKED_NO_AUTH_RESPONSE;
      case ZERO -> DropClassification.SCANNER_PROBE;
      default -> DropClassification.CLIENT_ABORTED_PRE_AUTH;
    };
  }

  private void evictIfFull(Object incomingKey) {
    if (active.containsKey(incomingKey) || active.size() < maxTracked) {
      return;
    }
    Object oldestKey = null;
    long oldestStartedAt = Long.MAX_VALUE;
    for (var entry : active.entrySet()) {
      long started = entry.getValue().startedAtMs;
      if (started < oldestStartedAt) {
        oldestStartedAt = started;
        oldestKey = entry.getKey();
      }
    }
    if (oldestKey != null) {
      active.remove(oldestKey);
    }
  }

  private static String tokenOrDash(@Nullable String raw) {
    if (raw == null || raw.isBlank()) {
      return "-";
    }
    var clean = BounceClassifier.sanitizeReason(raw).replace(' ', '_');
    return clean.isEmpty() ? "-" : clean;
  }

  private static String quoteLogfmt(String value) {
    var escaped = value.replace("\\", "\\\\").replace("\"", "\\\"");
    return "\"" + escaped + "\"";
  }

  private static final class Attempt {
    private final long startedAtMs;
    private final @Nullable String joinAddress;
    private int protocolVersion;
    private Stage stage = Stage.HANDSHAKE;
    private @Nullable String playerName;
    private @Nullable UUID playerUuid;
    private @Nullable String serverDisconnectReason;
    private int configPacketsSent;
    private @Nullable String lastConfigPacket;

    private Attempt(long startedAtMs, int protocolVersion, @Nullable String joinAddress) {
      this.startedAtMs = startedAtMs;
      this.protocolVersion = protocolVersion;
      this.joinAddress = joinAddress;
    }

    private synchronized void updateProtocolVersion(int resolved) {
      this.protocolVersion = resolved;
    }

    private synchronized void loginStart(@Nullable String username, @Nullable UUID claimedUuid) {
      this.stage = Stage.LOGIN_START;
      if (username != null && !username.isBlank()) {
        this.playerName = CombatClassifier.boundName(username);
      }
      this.playerUuid = claimedUuid;
    }

    private synchronized void advanceTo(Stage next) {
      this.stage = next;
    }

    private synchronized void loginSuccess(
        @Nullable UUID authenticatedUuid, @Nullable String authenticatedName) {
      this.stage = Stage.AWAITING_LOGIN_ACK;
      if (authenticatedUuid != null) {
        this.playerUuid = authenticatedUuid;
      }
      if (authenticatedName != null && !authenticatedName.isBlank()) {
        this.playerName = CombatClassifier.boundName(authenticatedName);
      }
    }

    private synchronized void configPacketSent(String packetName) {
      if (this.stage == Stage.AWAITING_LOGIN_ACK) {
        this.stage = Stage.CONFIGURATION;
      }
      if (this.configPacketsSent < Integer.MAX_VALUE) {
        this.configPacketsSent++;
      }
      this.lastConfigPacket = packetName;
    }

    private synchronized void serverDisconnect(String sanitizedReason) {
      this.serverDisconnectReason = sanitizedReason;
    }

    private synchronized ConnectionDrop toDrop(long nowMs) {
      var uuidKind = classifyUuid(playerUuid, playerName);
      var platform = uuidKind == UuidKind.BEDROCK_FLOODGATE ? Platform.BEDROCK : Platform.JAVA;
      var version = ProtocolVersions.clientVersion(platform, protocolVersion);
      var classification = classifyDrop(stage, uuidKind, serverDisconnectReason);
      long duration = Math.max(0L, nowMs - startedAtMs);
      var reason = serverDisconnectReason == null ? "" : serverDisconnectReason;
      return new ConnectionDrop(
          classification,
          stage,
          new Identity(playerName, playerUuid, uuidKind),
          new ClientMeta(protocolVersion, version, joinAddress),
          duration,
          new ConfigTrace(configPacketsSent, lastConfigPacket),
          reason);
    }
  }
}
