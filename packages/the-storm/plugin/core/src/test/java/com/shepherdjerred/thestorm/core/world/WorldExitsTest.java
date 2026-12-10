package com.shepherdjerred.thestorm.core.world;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class WorldExitsTest {

  private ServerMock server;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void aRegisteredWorldAnswersWithItsExitAndOthersHaveNone() {
    var creative = server.addSimpleWorld("creative");
    var overworld = server.addSimpleWorld("world");
    var exits = new WorldExits();
    var left = new ArrayList<Player>();
    var exit = new Recording(left);

    exits.register("creative", exit);

    assertThat(exits.exitFor(creative)).containsSame(exit);
    assertThat(exits.exitFor(overworld)).isEmpty();
    var player = server.addPlayer();
    exits.exitFor(creative).orElseThrow().leave(player);
    assertThat(left).containsExactly(player);
    assertThat(exits.exitFor(creative).orElseThrow().hint())
        .isEqualTo(Component.text("Type /creative leave to go back."));
  }

  @Test
  void unregisteringRemovesTheExitAndAllowsANewOne() {
    var creative = server.addSimpleWorld("creative");
    var exits = new WorldExits();
    exits.register("creative", new Recording(new ArrayList<>()));

    exits.unregister("creative");
    exits.unregister("never-registered");

    assertThat(exits.exitFor(creative)).isEmpty();
    var replacement = new Recording(new ArrayList<>());
    exits.register("creative", replacement);
    assertThat(exits.exitFor(creative)).containsSame(replacement);
  }

  @Test
  void aSecondExitForTheSameWorldIsAWiringBug() {
    var exits = new WorldExits();
    exits.register("creative", new Recording(new ArrayList<>()));

    var second = new Recording(new ArrayList<>());
    assertThatThrownBy(() -> exits.register("creative", second))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("creative");
  }

  private record Recording(List<Player> left) implements WorldExits.Exit {
    @Override
    public void leave(Player player) {
      left.add(player);
    }

    @Override
    public Component hint() {
      return Component.text("Type /creative leave to go back.");
    }
  }
}
