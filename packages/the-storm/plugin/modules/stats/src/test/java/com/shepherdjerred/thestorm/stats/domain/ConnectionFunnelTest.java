package com.shepherdjerred.thestorm.stats.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.stats.domain.ConnectionFunnel.DropClassification;
import com.shepherdjerred.thestorm.stats.domain.ConnectionFunnel.Stage;
import com.shepherdjerred.thestorm.stats.domain.ConnectionFunnel.UuidKind;
import java.time.Instant;
import java.time.InstantSource;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

final class ConnectionFunnelTest {

  private static final UUID MOJANG_UUID = UUID.fromString("fdcc5712-9caa-45e9-b997-476ab2cc5cb6");
  private static final UUID ZERO_UUID = new UUID(0L, 0L);
  private static final UUID FLOODGATE_UUID =
      UUID.fromString("00000000-0000-0000-0009-01f9e3d21001");

  @Test
  void classifiesConfigurationPhaseDropWithProtocolAndLastConfigPacket() {
    var clock = new MutableClock(Instant.parse("2026-11-24T17:51:00Z"));
    var funnel = new ConnectionFunnel(clock);
    var channel = new Object();

    funnel.onHandshake(channel, 777, "MC.TS-MC.NET:25565", true);
    funnel.onLoginStart(channel, "MMilkchan", MOJANG_UUID);
    funnel.onEncryptionRequest(channel);
    funnel.onEncryptionResponse(channel);
    funnel.onLoginSuccess(channel, MOJANG_UUID, "MMilkchan");
    funnel.onLoginSuccessAck(channel);
    funnel.onClientVersionResolved(channel, 776);
    funnel.onConfigServerPacket(channel, "UPDATE_ENABLED_FEATURES");
    funnel.onConfigServerPacket(channel, "REGISTRY_DATA");
    clock.advanceMillis(4_120);

    var drop = funnel.onDisconnect(channel).orElseThrow();
    assertThat(drop.classification()).isEqualTo(DropClassification.CONFIGURATION_DROP);
    assertThat(drop.stage()).isEqualTo(Stage.CONFIGURATION);
    assertThat(drop.identity().playerName()).isEqualTo("MMilkchan");
    assertThat(drop.identity().playerUuid()).isEqualTo(MOJANG_UUID);
    assertThat(drop.identity().uuidKind()).isEqualTo(UuidKind.MOJANG_V4);
    assertThat(drop.client().protocolVersion()).isEqualTo(776);
    assertThat(drop.client().clientVersion()).isEqualTo("26.2");
    assertThat(drop.client().joinAddress()).isEqualTo("mc.ts-mc.net");
    assertThat(drop.durationMs()).isEqualTo(4_120L);
    assertThat(drop.config().packetsSent()).isEqualTo(2);
    assertThat(drop.config().lastPacket()).isEqualTo("REGISTRY_DATA");
    assertThat(drop.reason()).isEmpty();
    assertThat(funnel.activeCount()).isZero();

    assertThat(ConnectionFunnel.formatLogLine(drop))
        .isEqualTo(
            "conn-drop classification=CONFIGURATION_DROP stage=CONFIGURATION player=MMilkchan"
                + " uuid=fdcc5712-9caa-45e9-b997-476ab2cc5cb6 uuidKind=MOJANG_V4 protocol=776"
                + " version=26.2 host=mc.ts-mc.net durationMs=4120 configPackets=2"
                + " lastConfigPacket=REGISTRY_DATA reason=\"\"");
    assertThat(ConnectionFunnel.formatConfigBounceReason(drop))
        .isEqualTo("Dropped in configuration (26.2 / protocol 776, last=REGISTRY_DATA)");
  }

  @Test
  void classifiesCrackedOfflineClientDropOnEncryptionRequest() {
    var clock = new MutableClock(Instant.parse("2026-11-23T08:39:33Z"));
    var funnel = new ConnectionFunnel(clock);
    var channel = new Object();
    var offlineUuid = ConnectionFunnel.offlineUuid("daksh69");

    assertThat(offlineUuid.toString()).isEqualTo("5c13b10c-7c8d-3e90-a5f5-f058361d70a1");

    funnel.onHandshake(channel, 777, "mc.ts-mc.net", true);
    funnel.onLoginStart(channel, "daksh69", offlineUuid);
    funnel.onEncryptionRequest(channel);
    clock.advanceMillis(180);

    var drop = funnel.onDisconnect(channel).orElseThrow();
    assertThat(drop.classification()).isEqualTo(DropClassification.CRACKED_NO_AUTH_RESPONSE);
    assertThat(drop.stage()).isEqualTo(Stage.AWAITING_ENCRYPTION_RESPONSE);
    assertThat(drop.identity().uuidKind()).isEqualTo(UuidKind.OFFLINE_V3);
  }

  @Test
  void classifiesZeroUuidScannerProbeOnEncryptionRequest() {
    var clock = new MutableClock(Instant.parse("2026-11-30T03:39:05Z"));
    var funnel = new ConnectionFunnel(clock);
    var channel = new Object();

    funnel.onHandshake(channel, 777, "ts-mc.net", true);
    funnel.onLoginStart(channel, "mcserverip", ZERO_UUID);
    funnel.onEncryptionRequest(channel);

    var drop = funnel.onDisconnect(channel).orElseThrow();
    assertThat(drop.classification()).isEqualTo(DropClassification.SCANNER_PROBE);
    assertThat(drop.identity().uuidKind()).isEqualTo(UuidKind.ZERO);
  }

  @Test
  void classifiesMidVerificationClientAbort() {
    var clock = new MutableClock(Instant.parse("2026-11-29T17:15:44Z"));
    var funnel = new ConnectionFunnel(clock);
    var channel = new Object();
    var validUuid = UUID.fromString("87821dfa-0f38-4e68-b432-87084c00f445");

    funnel.onHandshake(channel, 777, "mc.ts-mc.net", true);
    funnel.onLoginStart(channel, "TheYoungBugs", validUuid);
    funnel.onEncryptionRequest(channel);
    funnel.onEncryptionResponse(channel);
    clock.advanceMillis(950);

    var drop = funnel.onDisconnect(channel).orElseThrow();
    assertThat(drop.classification()).isEqualTo(DropClassification.CLIENT_ABORTED_VERIFYING);
    assertThat(drop.stage()).isEqualTo(Stage.VERIFYING_SESSION);
    assertThat(drop.identity().uuidKind()).isEqualTo(UuidKind.MOJANG_V4);
  }

  @Test
  void classifiesServerDisconnectAndSanitizesSecretsInReason() {
    var clock = new MutableClock(Instant.parse("2026-11-28T12:30:29Z"));
    var funnel = new ConnectionFunnel(clock);
    var channel = new Object();

    funnel.onHandshake(channel, 774, "ts-mc.net", true);
    funnel.onLoginStart(channel, "MoonPixel08", MOJANG_UUID);
    funnel.onEncryptionRequest(channel);
    funnel.onEncryptionResponse(channel);
    funnel.onServerDisconnect(
        channel, "§cmultiplayer.disconnect.unverified_username token=secret123");

    var drop = funnel.onDisconnect(channel).orElseThrow();
    assertThat(drop.classification()).isEqualTo(DropClassification.SERVER_DISCONNECT);
    assertThat(drop.reason())
        .isEqualTo("multiplayer.disconnect.unverified_username token=[redacted]")
        .doesNotContain("secret123");
    assertThat(ConnectionFunnel.formatLogLine(drop))
        .contains("reason=\"multiplayer.disconnect.unverified_username token=[redacted]\"");
  }

  @Test
  void ignoresStatusPingsAndClearsStateOnceClientEntersPlay() {
    var clock = new MutableClock(Instant.parse("2026-12-05T00:00:00Z"));
    var funnel = new ConnectionFunnel(clock);
    var pingChannel = new Object();
    var playChannel = new Object();

    funnel.onHandshake(pingChannel, 777, "ts-mc.net", false);
    assertThat(funnel.onDisconnect(pingChannel)).isEmpty();

    funnel.onHandshake(playChannel, 776, "ts-mc.net", true);
    funnel.onLoginStart(playChannel, "Jokerborne", MOJANG_UUID);
    funnel.onEncryptionRequest(playChannel);
    funnel.onEncryptionResponse(playChannel);
    funnel.onLoginSuccess(playChannel, MOJANG_UUID, "Jokerborne");
    funnel.onLoginSuccessAck(playChannel);
    funnel.onConfigServerPacket(playChannel, "REGISTRY_DATA");
    funnel.onConfigEndAck(playChannel);

    assertThat(funnel.activeCount()).isZero();
    assertThat(funnel.onDisconnect(playChannel)).isEmpty();
  }

  @Test
  void recognizesFloodgateBedrockUuidAndEvictsOldestAtCapacity() {
    var clock = new MutableClock(Instant.parse("2026-12-05T01:00:00Z"));
    var funnel = new ConnectionFunnel(clock, 2);
    var first = new Object();
    var second = new Object();
    var third = new Object();

    funnel.onHandshake(first, 0, "ts-mc.net", true);
    funnel.onLoginStart(first, ".BedrockUser", FLOODGATE_UUID);
    clock.advanceMillis(100);
    funnel.onHandshake(second, 777, "ts-mc.net", true);
    clock.advanceMillis(100);
    funnel.onHandshake(third, 777, "ts-mc.net", true);

    assertThat(funnel.activeCount()).isEqualTo(2);
    assertThat(funnel.onDisconnect(first)).isEmpty();
    assertThat(funnel.onDisconnect(second)).isPresent();
    assertThat(funnel.onDisconnect(third)).isPresent();

    var bedrock = new Object();
    funnel.onHandshake(bedrock, 0, "ts-mc.net", true);
    funnel.onLoginStart(bedrock, ".BedrockUser", FLOODGATE_UUID);
    var drop = funnel.onDisconnect(bedrock).orElseThrow();
    assertThat(drop.identity().uuidKind()).isEqualTo(UuidKind.BEDROCK_FLOODGATE);
    assertThat(drop.client().clientVersion()).isEqualTo("bedrock");
  }

  private static final class MutableClock implements InstantSource {
    private final AtomicReference<Instant> current;

    private MutableClock(Instant start) {
      this.current = new AtomicReference<>(start);
    }

    private void advanceMillis(long deltaMs) {
      current.updateAndGet(now -> now.plusMillis(deltaMs));
    }

    @Override
    public Instant instant() {
      return current.get();
    }
  }
}
