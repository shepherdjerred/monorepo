package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.stats.domain.GeoIpDatabase;
import java.time.Instant;
import java.util.UUID;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.junit.jupiter.api.Test;

final class PlayerStateReaderTest {

  private static PlayerStateReader reader() {
    return new PlayerStateReader(
        mock(Server.class),
        StatsPaperPorts.discover(new Services()),
        () -> Instant.parse("2026-12-22T00:00:00Z"),
        GeoIpDatabase.empty());
  }

  @Test
  void returnsNullWithoutCallingGetPingWhenPlayerIsOffline() {
    var player = mock(Player.class);
    when(player.isOnline()).thenReturn(false);

    assertThat(reader().pingOf(player)).isNull();
    verify(player, never()).getPing();
  }

  @Test
  void returnsNullWhenGetPingThrowsUnsupportedOperationExceptionDuringSpawn() {
    var player = mock(Player.class);
    when(player.isOnline()).thenReturn(true);
    when(player.getUniqueId()).thenReturn(UUID.randomUUID());
    when(player.getClientBrandName()).thenReturn("vanilla");
    when(player.getPing()).thenThrow(new UnsupportedOperationException("ping unavailable"));

    assertThat(reader().pingOf(player)).isNull();
  }

  @Test
  void returnsClampedPingForOnlinePlayer() {
    var player = mock(Player.class);
    when(player.isOnline()).thenReturn(true);
    when(player.getUniqueId()).thenReturn(UUID.randomUUID());
    when(player.getClientBrandName()).thenReturn("vanilla");
    when(player.getPing()).thenReturn(42);

    assertThat(reader().pingOf(player)).isEqualTo(42);
  }
}
