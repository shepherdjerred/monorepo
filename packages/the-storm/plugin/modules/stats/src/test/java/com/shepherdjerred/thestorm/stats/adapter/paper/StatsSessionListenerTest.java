package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.stats.app.StatsService;
import java.time.InstantSource;
import java.util.UUID;
import org.bukkit.GameMode;
import org.bukkit.entity.Player;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.junit.jupiter.api.Test;

final class StatsSessionListenerTest {
  @Test
  void savedGameModeBeforeJoinDoesNotSampleTheUnconnectedPlayer() {
    var stateReader = mock(PlayerStateReader.class);
    when(stateReader.time()).thenReturn(InstantSource.system());
    var service = mock(StatsService.class);
    var listener = new StatsSessionListener(service, stateReader);
    var player = mock(Player.class);
    when(player.getUniqueId()).thenReturn(UUID.randomUUID());
    when(player.isOnline()).thenReturn(false);

    listener.onGameModeChange(
        new PlayerGameModeChangeEvent(
            player, GameMode.CREATIVE, PlayerGameModeChangeEvent.Cause.UNKNOWN, null));

    verify(stateReader, never()).sampleWithMode(player, GameMode.CREATIVE);
    verifyNoInteractions(service);
  }
}
