package com.shepherdjerred.thestorm.core.ui.menu;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.bukkit.Material;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class MenuListenerTest {
  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void onlyTheViewerCanQueueOneActionPerTick() {
    var server = MockBukkit.mock();
    var player = server.addPlayer();
    var calls = new AtomicInteger();
    var button =
        MenuButton.of(ItemStack.of(Material.PAPER), (who, click) -> calls.incrementAndGet());
    var holder = new MenuHolder(player.getUniqueId(), Map.of(0, button));
    assertThat(holder.reserve(server.addPlayer(), 0)).isFalse();
    assertThat(holder.reserve(player, 1)).isFalse();
    assertThat(holder.reserve(player, 0)).isTrue();
    assertThat(holder.reserve(player, 0)).isFalse();
    holder.click(player, 0, ClickType.LEFT);
    assertThat(calls.get()).isOne();
    assertThat(holder.reserve(player, 0)).isTrue();
  }
}
