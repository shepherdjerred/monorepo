package com.shepherdjerred.thestorm.arena;

import static com.shepherdjerred.thestorm.arena.ArenaHarness.messages;
import static com.shepherdjerred.thestorm.arena.DuelMenuPaperTest.label;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.arena.app.DuelResults;
import java.nio.file.Path;
import java.time.Duration;
import org.bukkit.GameMode;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class DuelRoundsPaperTest {
  @TempDir Path directory;

  @Test
  @Tag("simulation")
  void celebrationsLockCombatBeforeTheNextRoundAndTheReturnHome() {
    try (var harness = ArenaHarness.start(directory)) {
      var red = harness.server.addPlayer("Alice");
      var blue = harness.server.addPlayer("Bob");
      var redId = red.getUniqueId();
      var blueId = blue.getUniqueId();
      var presence = harness.services.require(ArenaPresence.class);
      DuelPaperTest.host(harness, red, "1v1 fair");
      red.performCommand("duel set wins 2");
      blue.performCommand("duel join blue");
      red.performCommand("duel ready");
      blue.performCommand("duel ready");
      harness.until(() -> blue.getLocation().getBlockZ() == 182);
      harness.clock.advance(Duration.ofSeconds(5));
      harness.until(() -> presence.canHit(redId, blueId));
      var first = presence.duel(redId).orElseThrow();
      assertThat(blue.simulateDamage(100, red).isCancelled()).isTrue();
      harness.clock.advance(Duration.ofSeconds(2));
      harness.server.getScheduler().performTicks(5);
      assertThat(presence.canHit(redId, blueId)).isFalse();
      assertThat(presence.duel(redId).orElseThrow().life()).isEqualTo(first.life());
      harness.clock.advance(Duration.ofSeconds(1));
      harness.until(() -> presence.duel(redId).orElseThrow().life() > first.life());
      assertThat(presence.canHit(redId, blueId)).isFalse();
      harness.clock.advance(Duration.ofSeconds(5));
      harness.until(() -> presence.canHit(redId, blueId));
      assertThat(blue.simulateDamage(100, red).isCancelled()).isTrue();
      harness.clock.advance(Duration.ofSeconds(4));
      harness.server.getScheduler().performTicks(5);
      assertThat(presence.canHit(redId, blueId)).isFalse();
      assertThat(red.getGameMode()).isEqualTo(GameMode.ADVENTURE);
      blue.performCommand("duel leave");
      assertThat(blue.getGameMode()).isEqualTo(GameMode.SURVIVAL);
      harness.clock.advance(Duration.ofSeconds(1));
      harness.until(() -> red.getGameMode() == GameMode.SURVIVAL);
      assertThat(messages(red)).anyMatch(message -> message.contains("Red wins"));
      assertThat(red.getInventory().isEmpty()).isTrue();
      var results = harness.services.require(DuelResults.class).after(0, 10).join();
      assertThat(results).hasSize(1);
      var match =
          tools.jackson.databind.json.JsonMapper.builder()
              .build()
              .readTree(results.getFirst().json());
      assertThat(match.path("rounds").size()).isEqualTo(2);
      assertThat(match.path("winner").asString()).isEqualTo("red");
      assertThat(match.path("events").size()).isGreaterThanOrEqualTo(2);
      red.performCommand("duel compare Bob");
      harness.until(() ->
          red.getOpenInventory().getTopInventory() != null
              && red.getOpenInventory().getTopInventory().contains(org.bukkit.Material.BOOK));
      assertThat(label(red, 0)).contains("Against Bob", "1W");
      red.closeInventory();
      red.performCommand("duel history");
      harness.until(() ->
          red.getOpenInventory().getTopInventory() != null
              && red.getOpenInventory().getTopInventory().contains(org.bukkit.Material.BOOK));
      assertThat(label(red, 0)).contains("Copper Gulch", "Red 2");
    }
  }
}
