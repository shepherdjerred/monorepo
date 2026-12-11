package com.shepherdjerred.thestorm.arena;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * The Mob Arena announced in game on MockBukkit: an opened lobby and a started run reach every
 * online player as {@code [Games]} lines whose buttons join or watch that arena.
 */
final class ArenaGameAnnouncementsTest {

  @TempDir Path directory;
  private @Nullable ArenaHarness running;

  @AfterEach
  void stop() {
    if (running != null) {
      running.close();
    }
  }

  @Test
  void anOpenedLobbyAndAStartedRunAreAnnouncedWithJoinAndWatchButtons() {
    var harness = ArenaHarness.prepare(directory);
    running = harness;
    harness.announceGames = true;
    harness.enable(directory);
    var bob = harness.server.addPlayer("Bob");
    var alice = harness.server.addPlayer("Alice");
    var presence = harness.services.require(ArenaPresence.class);

    harness.until(() -> {
      alice.performCommand("arena join colosseum");
      return presence.arenaOf(alice.getUniqueId()).isPresent();
    });
    var lobby = next(harness, bob);
    assertThat(plain(lobby)).isEqualTo("[Games]: The Colosseum lobby opened by Alice · [Join]");
    assertThat(clicks(lobby)).containsExactly("/arena join colosseum");

    alice.performCommand("arena class knight");
    harness.until(() -> {
      harness.server.dispatchCommand(harness.server.getConsoleSender(), "arena start colosseum");
      return alice.getLocation().getX() == 1030.5;
    });
    var started = next(harness, bob);
    assertThat(plain(started)).isEqualTo("[Games]: The Colosseum started with 1 player · [Watch]");
    assertThat(clicks(started)).containsExactly("/arena spec colosseum");
  }

  /**
   * The next game announcement {@code player} hears, waiting for the main thread to deliver it and
   * skipping anything else they were sent.
   */
  private static Component next(ArenaHarness harness, PlayerMock player) {
    var heard = new ArrayList<Component>();
    harness.until(() -> {
      var message = player.nextComponentMessage();
      if (message != null && plain(message).startsWith("[Games]")) {
        heard.add(message);
      }
      return !heard.isEmpty();
    });
    return requireNonNull(heard.getFirst());
  }

  private static String plain(Component message) {
    return PlainTextComponentSerializer.plainText().serialize(message);
  }

  private static List<String> clicks(Component message) {
    var out = new ArrayList<String>();
    collect(message, out);
    return out;
  }

  private static void collect(Component component, List<String> out) {
    var click = component.clickEvent();
    if (click != null
        && ClickEvent.Action.RUN_COMMAND.equals(click.action())
        && click.payload() instanceof ClickEvent.Payload.Text text) {
      out.add(text.value());
    }
    component.children().forEach(child -> collect(child, out));
  }
}
