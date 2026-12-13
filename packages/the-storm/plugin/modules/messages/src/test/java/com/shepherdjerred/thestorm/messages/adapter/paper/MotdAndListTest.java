package com.shepherdjerred.thestorm.messages.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.destroystokyo.paper.event.server.PaperServerListPingEvent;
import com.destroystokyo.paper.network.StatusClient;
import com.shepherdjerred.thestorm.core.players.HostPresence;
import java.net.InetSocketAddress;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import net.kyori.adventure.text.Component;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class MotdAndListTest {

  private static final UUID HOST_UUID = UUID.fromString("455dad50-64e1-45ce-a45e-550b90c1d7b0");

  private static final StatusClient CLIENT =
      new StatusClient() {
        @Override
        public InetSocketAddress getAddress() {
          return InetSocketAddress.createUnresolved("127.0.0.1", 25565);
        }

        @Override
        public java.net.SocketAddress getSocketAddress() {
          return getAddress();
        }

        @Override
        public int getProtocolVersion() {
          return 770;
        }

        @Override
        public InetSocketAddress getVirtualHost() {
          return InetSocketAddress.createUnresolved("ts-mc.net", 25565);
        }
      };

  private ServerMock server;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  @Test
  void pingIncludesVirtualHostWhenActiveAndAvoidsDuplicates() {
    var presence = new HostPresence();
    var listener =
        new MotdListener(List.of(lines("The Storm", "Survival")), presence, Optional::empty);

    var inactivePing =
        new PaperServerListPingEvent(CLIENT, Component.empty(), 0, 20, "26.3", 770, null);
    listener.onPing(inactivePing);
    assertThat(inactivePing.getNumPlayers()).isZero();
    assertThat(inactivePing.getListedPlayers()).isEmpty();

    presence.activate(
        new HostPresence.Identity(HOST_UUID, "XiguaJerred", Optional.empty(), 32, true));

    var activePing =
        new PaperServerListPingEvent(CLIENT, Component.empty(), 0, 20, "26.3", 770, null);
    listener.onPing(activePing);
    assertThat(activePing.getNumPlayers()).isEqualTo(1);
    assertThat(activePing.getListedPlayers())
        .containsExactly(new PaperServerListPingEvent.ListedPlayerInfo("XiguaJerred", HOST_UUID));

    // When real host is already listed, do not double-count
    var realOnlinePing =
        new PaperServerListPingEvent(CLIENT, Component.empty(), 1, 20, "26.3", 770, null);
    realOnlinePing
        .getListedPlayers()
        .add(new PaperServerListPingEvent.ListedPlayerInfo("XiguaJerred", HOST_UUID));
    listener.onPing(realOnlinePing);
    assertThat(realOnlinePing.getNumPlayers()).isEqualTo(1);
    assertThat(realOnlinePing.getListedPlayers()).hasSize(1);
  }

  @Test
  void seasonalMotdKeepsTheTopAndPausesOrdinaryRotation() {
    var seasonal = new AtomicReference<>(Optional.<Component>empty());
    var ordinary = lines("The Storm", "Build a town");
    var next = lines("The Storm", "Find your first home");
    var listener = new MotdListener(List.of(ordinary, next), new HostPresence(), seasonal::get);
    var ping = new PaperServerListPingEvent(CLIENT, Component.empty(), 0, 20, "26.3", 770, null);

    listener.onPing(ping);
    assertThat(ping.motd()).isEqualTo(ordinary.ordinary());

    seasonal.set(Optional.of(Component.text("The Winter Vigil is here!")));
    listener.onPing(ping);
    assertThat(ping.motd()).isEqualTo(lines("The Storm", "The Winter Vigil is here!").ordinary());

    seasonal.set(Optional.empty());
    listener.onPing(ping);
    assertThat(ping.motd()).isEqualTo(next.ordinary());
  }

  @Test
  void listCommandIncludesActiveVirtualHost() {
    var presence = new HostPresence();
    var command = new ListCommand(server, presence);
    var console = server.getConsoleSender();

    assertThat(command.visibleNames(console)).isEmpty();

    presence.activate(
        new HostPresence.Identity(HOST_UUID, "XiguaJerred", Optional.empty(), 32, true));
    assertThat(command.visibleNames(console)).containsExactly("XiguaJerred");

    var alice = server.addPlayer("Alice");
    assertThat(command.visibleNames(console)).containsExactly("Alice", "XiguaJerred");

    command.show(console);
    assertThat(
            net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText()
                .serialize(java.util.Objects.requireNonNull(console.nextComponentMessage())))
        .startsWith("There are 2 of a max of ")
        .endsWith("players online: Alice, XiguaJerred");

    command.show(alice);
    assertThat(
            net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText()
                .serialize(java.util.Objects.requireNonNull(alice.nextComponentMessage())))
        .startsWith("[Players]: There are 2 of a max of ")
        .endsWith("players online: Alice, XiguaJerred");
  }

  private static MotdListener.Lines lines(String top, String bottom) {
    return new MotdListener.Lines(Component.text(top), Component.text(bottom));
  }
}
