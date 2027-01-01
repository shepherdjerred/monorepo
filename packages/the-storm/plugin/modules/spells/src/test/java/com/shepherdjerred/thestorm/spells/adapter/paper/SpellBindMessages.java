package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.fail;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Collects command replies while MockBukkit ticks through asynchronous spell binds. */
final class SpellBindMessages {
  @FunctionalInterface
  interface Tick {
    void advance() throws InterruptedException;
  }

  private final Tick clock;

  SpellBindMessages(Tick clock) {
    this.clock = clock;
  }

  /** Lines a bind heard while it waited for its outcome; {@link #said} returns them first. */
  private final Map<UUID, List<String>> heard = new HashMap<>();

  /**
   * Binds a focus and ticks until the player hears the outcome, not just the "Binding your
   * focus..." progress line: the bind saves asynchronously, so a fixed wait is too short on a busy
   * machine.
   */
  void bind(PlayerMock player, String spell) {
    player.performCommand("spells bind " + spell);
    var lines = heard.computeIfAbsent(player.getUniqueId(), id -> new ArrayList<>());
    var start = lines.size();
    try {
      for (var tick = 0; tick < 2_000; tick++) {
        clock.advance();
        lines.addAll(drain(player));
        if (lines.subList(start, lines.size()).stream()
            .anyMatch(line -> !line.contains("Binding your focus"))) {
          return;
        }
      }
    } catch (InterruptedException failure) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException("interrupted while waiting for a focus bind", failure);
    }
  }

  private static String plain(Component component) {
    return PlainTextComponentSerializer.plainText().serialize(component);
  }

  List<String> said(PlayerMock player) {
    var lines = new ArrayList<>(heard.getOrDefault(player.getUniqueId(), List.of()));
    heard.remove(player.getUniqueId());
    lines.addAll(drain(player));
    return lines;
  }

  private static List<String> drain(PlayerMock player) {
    var lines = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      lines.add(plain(message));
    }
    return lines;
  }

  void settleUntilHeard(PlayerMock player, String text) {
    var lines = heard.computeIfAbsent(player.getUniqueId(), id -> new ArrayList<>());
    try {
      for (var tick = 0; tick < 2_000; tick++) {
        clock.advance();
        lines.addAll(drain(player));
        if (lines.stream().anyMatch(line -> line.contains(text))) {
          return;
        }
      }
    } catch (InterruptedException failure) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException("interrupted while waiting for " + text, failure);
    }
    fail("%s never heard %s", player.getName(), text);
  }
}
