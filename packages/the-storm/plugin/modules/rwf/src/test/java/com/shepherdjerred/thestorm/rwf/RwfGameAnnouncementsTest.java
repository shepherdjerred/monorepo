package com.shepherdjerred.thestorm.rwf;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.rwf.domain.match.MatchSnapshot;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Search and Destroy announced in game on MockBukkit: a human opening the lobby and the match going
 * live reach every online player the join rollout admits, as {@code [Games]} lines whose button
 * runs {@code /rwf join}.
 */
final class RwfGameAnnouncementsTest {

  @TempDir Path directory;
  private @Nullable RwfHarness running;

  @AfterEach
  void stop() {
    if (running != null) {
      running.close();
    }
  }

  @Test
  void theLobbyAndTheStartAreAnnouncedWithAJoinButtonToAdmittedPlayers() {
    var harness = RwfHarness.prepare(directory);
    running = harness;
    var carol = harness.server.addPlayer("Carol");
    harness.joinGate =
        player -> CompletableFuture.completedFuture(!player.equals(carol.getUniqueId()));
    harness.announceGames = true;
    harness.enable(directory);
    var bob = harness.server.addPlayer("Bob");
    var alice = harness.loadedPlayer("Alice");

    harness.enter(alice);
    var lobby = next(harness, bob);
    assertThat(plain(lobby))
        .isEqualTo("[Games]: Search and Destroy lobby opened by Alice · [Join]");
    assertThat(clicks(lobby)).containsExactly("/rwf join");

    harness.goLive(alice);
    assertThat(harness.snapshot().phase()).isEqualTo(MatchSnapshot.PhaseKind.LIVE);
    var started = next(harness, bob);
    assertThat(plain(started))
        .isEqualTo(
            "[Games]: Search and Destroy started on Training Yard with 1 player · [Watch & queue]");
    assertThat(clicks(started)).containsExactly("/rwf join");

    assertThat(RwfHarness.messages(carol)).noneMatch(line -> line.startsWith("[Games]"));
  }

  /**
   * The next game announcement {@code player} hears, waiting for the main thread to deliver it and
   * skipping anything else they were sent.
   */
  private static Component next(RwfHarness harness, PlayerMock player) {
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
