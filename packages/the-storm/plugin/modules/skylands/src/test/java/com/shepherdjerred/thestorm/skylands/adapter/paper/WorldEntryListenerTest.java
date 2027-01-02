package com.shepherdjerred.thestorm.skylands.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.skylands.app.AccessList;
import com.shepherdjerred.thestorm.skylands.app.NoKills;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsAccess;
import java.util.List;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class WorldEntryListenerTest {
  private final AccessList access = new AccessList(NoKills.loaded());
  private final WorldEntry entry = new WorldEntry();
  private final SealedWorlds sealed = new SealedWorlds();
  private final WorldEntryListener listener =
      new WorldEntryListener(entry, sealed, Player::teleport);
  private ServerMock server;
  private World home;
  private World skylands;
  private World arena;
  private PlayerMock player;
  private Location refuge;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    home = server.addSimpleWorld("world");
    skylands = server.addSimpleWorld("skylands");
    arena = server.addSimpleWorld("arena");
    sealed.seal(arena);
    player = server.addPlayer("Tester");
    refuge = new Location(home, 1, 70, 1);
    entry.restrict("skylands", access);
    entry.sendTo(() -> Optional.of(refuge));
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  private void allow(String... names) {
    access.update(new SkylandsAccess(false, List.of(names)));
  }

  private PlayerTeleportEvent move(World from, World to) {
    var event = new PlayerTeleportEvent(player, from.getSpawnLocation(), to.getSpawnLocation());
    listener.teleport(event);
    return event;
  }

  @Test
  void stopsOnlyPlayersWhoAreNotListed() {
    allow();
    assertThat(move(home, skylands).isCancelled()).isTrue();
    allow("Tester");
    assertThat(move(home, skylands).isCancelled()).isFalse();
  }

  @Test
  void neverStopsAPlayerFromLeavingOrMovingAroundInside() {
    allow();
    assertThat(move(skylands, home).isCancelled()).isFalse();
    assertThat(move(skylands, skylands).isCancelled()).isFalse();
  }

  @Test
  void sendsAPlayerReturningFromAMatchToSafetyInsteadOfKeepingThemThere() {
    allow();
    var event = move(arena, skylands);
    assertThat(event.isCancelled()).isFalse();
    assertThat(event.getTo()).isEqualTo(refuge);
  }

  @Test
  void sendsOutAPlayerWhoLostAccessButNotWhileTheListIsUnknown() {
    player.teleport(skylands.getSpawnLocation());
    listener.sendOut(server);
    assertThat(player.getWorld()).isEqualTo(skylands);
    allow();
    listener.sendOut(server);
    assertThat(player.getWorld()).isEqualTo(home);
  }
}
