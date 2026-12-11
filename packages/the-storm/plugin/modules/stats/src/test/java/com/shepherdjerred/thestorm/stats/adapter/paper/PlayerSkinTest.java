package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.stats.domain.GeoIpDatabase;
import java.net.URI;
import java.time.Instant;
import org.bukkit.Bukkit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

/** The live reader reports the skin texture hash of a player's current profile. */
final class PlayerSkinTest {

  private static final String HASH =
      "1a4af718455d4aab528e7a61f86fa25e6a369d1768dcb13f7df319a713eb810b";

  private ServerMock server;
  private PlayerStateReader reader;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    reader =
        new PlayerStateReader(
            server,
            StatsPaperPorts.discover(new Services()),
            () -> Instant.parse("2026-12-01T00:00:00Z"),
            GeoIpDatabase.empty());
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  @Test
  void reportsTheHashOfTheProfileSkin() throws Exception {
    var player = server.addPlayer("Skinned");
    var profile = Bukkit.createProfile(player.getUniqueId(), "Skinned");
    profile
        .getTextures()
        .setSkin(URI.create("https://textures.minecraft.net/texture/" + HASH).toURL());
    player.setPlayerProfile(profile);

    assertThat(reader.skinTextureHash(player)).isEqualTo(HASH);
  }

  @Test
  void reportsNullWhenTheProfileHasNoSkin() {
    var player = server.addPlayer("Steve");

    assertThat(reader.skinTextureHash(player)).isNull();
  }

  @Test
  void reportsNullWhenTheSkinIsNotAMojangTexture() throws Exception {
    var player = server.addPlayer("Odd");
    var profile = Bukkit.createProfile(player.getUniqueId(), "Odd");
    profile.getTextures().setSkin(URI.create("https://example.com/skin.png").toURL());
    player.setPlayerProfile(profile);

    assertThat(reader.skinTextureHash(player)).isNull();
  }
}
