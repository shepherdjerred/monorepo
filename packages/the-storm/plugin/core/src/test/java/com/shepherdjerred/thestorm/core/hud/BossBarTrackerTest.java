package com.shepherdjerred.thestorm.core.hud;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class BossBarTrackerTest {
  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void mutingHidesBarsAndUnmutingRestoresOnlyActiveRequests() {
    var server = MockBukkit.mock();
    var player = server.addPlayer();
    var goal =
        BossBar.bossBar(Component.text("Goal"), 0, BossBar.Color.GREEN, BossBar.Overlay.PROGRESS);
    var lobby =
        BossBar.bossBar(Component.text("Lobby"), 0, BossBar.Color.YELLOW, BossBar.Overlay.PROGRESS);
    var enabled = new AtomicBoolean(true);
    var tracker = new BossBarTracker(ignored -> enabled.get());

    tracker.show(player, goal);
    tracker.show(player, lobby);
    assertThat(shown(player)).containsExactlyInAnyOrder(goal, lobby);

    enabled.set(false);
    tracker.refresh(player.getUniqueId());
    tracker.hide(player, lobby);
    assertThat(player.activeBossBars()).isEmpty();
    enabled.set(true);
    tracker.refresh(player.getUniqueId());
    assertThat(shown(player)).containsExactly(goal);

    tracker.forget(player.getUniqueId());
    tracker.refresh(player.getUniqueId());
    assertThat(player.activeBossBars()).isEmpty();
  }

  private static List<BossBar> shown(PlayerMock player) {
    var bars = new ArrayList<BossBar>();
    player.activeBossBars().forEach(bars::add);
    return bars;
  }
}
