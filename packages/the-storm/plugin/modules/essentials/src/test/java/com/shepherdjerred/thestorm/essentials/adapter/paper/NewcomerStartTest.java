package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import io.papermc.paper.connection.PlayerConfigurationConnection;
import io.papermc.paper.event.player.AsyncPlayerSpawnLocationEvent;
import java.lang.reflect.Proxy;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Location;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

final class NewcomerStartTest {

  private final ServerMock server = MockBukkit.mock();
  private final WorldMock world = server.addSimpleWorld("world");
  private final Location vanilla = new Location(world, 200, 70, 200);
  private final Location plaza = new Location(world, 6.5, 73, 118.5, 233, 0);
  private final NewcomerStart start = start("world");

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private NewcomerStart start(String in) {
    return new NewcomerStart(
        server, ComponentLogger.logger("essentials"), new Position(in, 6.5, 73, 118.5, 233, 0));
  }

  private Location login(NewcomerStart listener, boolean fresh) {
    var connection =
        (PlayerConfigurationConnection)
            Proxy.newProxyInstance(
                getClass().getClassLoader(),
                new Class<?>[] {PlayerConfigurationConnection.class},
                (_, method, _) -> {
                  throw new UnsupportedOperationException(method.getName());
                });
    var event = new AsyncPlayerSpawnLocationEvent(connection, vanilla.clone(), fresh);
    listener.login(event);
    return event.getSpawnLocation();
  }

  @Test
  void onlyNewPlayersStartAtTheNewcomerSpawn() {
    assertThat(login(start, true)).isEqualTo(plaza);
    assertThat(login(start, false)).isEqualTo(vanilla);
  }

  @Test
  void aNewPlayerWhoStartedElsewhereIsNoticed() {
    assertThat(start.arrived("Alice", plaza)).isTrue();
    assertThat(start.arrived("Alice", vanilla)).isFalse();
    var nether = server.addSimpleWorld("nether");
    assertThat(start.arrived("Alice", new Location(nether, 6.5, 73, 118.5))).isFalse();
  }

  @Test
  void aMissingSpawnWorldLeavesTheServersChoiceAndIsNoticed() {
    var lost = start("gone");
    assertThat(login(lost, true)).isEqualTo(vanilla);
    assertThat(lost.arrived("Alice", vanilla)).isFalse();
  }
}
