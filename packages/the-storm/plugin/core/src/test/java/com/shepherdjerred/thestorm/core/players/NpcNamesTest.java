package com.shepherdjerred.thestorm.core.players;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class NpcNamesTest {
  private final NpcNames names = new NpcNames();

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void theOwningModuleNamesItsBodyAndPeopleAreNeverNpcs() {
    var server = MockBukkit.mock();
    var guard =
        new PlayerMock(server, "npc-17", UUID.fromString("87a3d748-fb13-2207-99e3-36a79ff86c16"));
    var human = server.addPlayer("Alice");

    assertThat(names.nameOf(guard)).contains(guard.name());

    names.register(entity ->
        entity.equals(guard) ? Optional.of(Component.text("Captain Rowan")) : Optional.empty());

    assertThat(names.nameOf(guard)).contains(Component.text("Captain Rowan"));
    assertThat(names.nameOf(human)).isEmpty();
  }
}
