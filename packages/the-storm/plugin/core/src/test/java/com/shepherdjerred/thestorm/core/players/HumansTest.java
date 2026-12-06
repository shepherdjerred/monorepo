package com.shepherdjerred.thestorm.core.players;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class HumansTest {

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void acceptsStandardJavaAndFloodgateBedrockPlayers() {
    var server = MockBukkit.mock();
    var javaPlayer =
        new PlayerMock(server, "JavaHero", UUID.fromString("28d6b267-768f-44b0-aa4b-d4a928f1be5e"));
    var bedrockPlayer =
        new PlayerMock(
            server, ".BedrockHero", UUID.fromString("00000000-0000-0000-0009-01f44b8ec68d"));

    assertThat(Humans.isHuman(javaPlayer)).isTrue();
    assertThat(Humans.isHuman(bedrockPlayer)).isTrue();
  }

  @Test
  void rejectsNpcMetadataAndCitizensVersionTwoUuids() {
    var server = MockBukkit.mock();
    var metadataNpc =
        new PlayerMock(
            server, "TaggedNpc", UUID.fromString("28d6b267-768f-44b0-aa4b-d4a928f1be5e")) {
          @Override
          public boolean hasMetadata(String metadataKey) {
            return "NPC".equals(metadataKey) || super.hasMetadata(metadataKey);
          }
        };

    // Citizens2 NPCs use RFC 4122 version-2 UUIDs even if NPC metadata is absent on death.
    var citizensUuidNpc =
        new PlayerMock(
            server, "BridgeHobo", UUID.fromString("87a3d748-fb13-2207-99e3-36a79ff86c16"));

    assertThat(Humans.isHuman(metadataNpc)).isFalse();
    assertThat(Humans.isHuman(citizensUuidNpc)).isFalse();
  }
}
