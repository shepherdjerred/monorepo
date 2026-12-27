package com.shepherdjerred.thestorm.snd;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.snd.app.SndFeatures;
import java.nio.file.Path;
import org.bukkit.Material;
import org.bukkit.block.BlockFace;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** What a player is told as a match starts, and holds once they are out of it. */
final class SndPlayerViewTest {

  @TempDir Path directory;
  private @Nullable SndHarness running;

  @AfterEach
  void stop() {
    if (running != null) {
      running.close();
    }
  }

  private SndHarness start() {
    var harness = SndHarness.prepare(directory);
    running = harness;
    harness.features =
        new SndFeatures(false, false, false, true, true, false, false, false, false, false, false);
    return harness.enable(directory);
  }

  private static void fall(SndHarness harness, PlayerMock player) {
    player.setHealth(0);
    harness.until(() -> !harness.combatant(player).alive());
    player.respawn();
    harness.until(player::isFlying);
  }

  @Test
  void theMatchStartTellsEachThingOnce() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");

    harness.goLive(alice);

    var chat = SndHarness.messages(alice);
    assertThat(chat).filteredOn(line -> line.contains("The game will begin in")).hasSize(1);
    assertThat(chat).filteredOn(line -> line.contains("recorded")).hasSize(1);
    assertThat(chat).filteredOn(line -> line.contains("The game has begun!")).hasSize(1);
    assertThat(chat).filteredOn(line -> line.contains("You are in")).hasSize(1);
    assertThat(chat).noneMatch(line -> line.contains("There are"));
    assertThat(chat).filteredOn(line -> line.contains("joined the match")).hasSize(1);
  }

  @Test
  void theFallenLeaveWithTheRedDye() {
    var harness = start();
    var alice = harness.loadedPlayer("Alice");
    harness.goLive(alice);
    fall(harness, alice);
    var item = requireNonNull(alice.getInventory().getItem(6));
    assertThat(item.getType()).isEqualTo(Material.RED_DYE);

    harness
        .server
        .getPluginManager()
        .callEvent(
            new PlayerInteractEvent(alice, Action.RIGHT_CLICK_AIR, item, null, BlockFace.SELF));

    harness.until(() -> !harness.inMatch(alice));
    harness.until(() -> alice.getWorld().equals(harness.overworld));
  }
}
