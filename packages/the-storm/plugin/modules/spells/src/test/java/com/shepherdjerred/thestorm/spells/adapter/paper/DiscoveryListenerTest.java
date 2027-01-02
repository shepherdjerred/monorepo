package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

final class DiscoveryListenerTest {
  private final Harness harness = new Harness();
  private final SpellItems items = new SpellItems(harness.plugin, harness.config);

  private final DiscoveryListener listener =
      new DiscoveryListener(items, harness.say, new DuelMagic(new Services()));

  @AfterEach
  void close() {
    harness.close();
  }

  @Test
  void readingUpdatesTheExactHandAndLearnedStateTogether() {
    var player = harness.server.addPlayer();
    var book = items.book("blink", 2).orElseThrow();
    var inventory = player.getInventory();
    inventory.setItemInMainHand(book);
    inventory.setItemInOffHand(book.clone());

    var read = new PlayerItemConsumeEvent(player, book, EquipmentSlot.OFF_HAND);
    listener.onRead(read);

    assertThat(read.isCancelled()).isTrue();
    assertThat(inventory.getItemInOffHand().getAmount()).isOne();
    assertThat(inventory.getItemInMainHand().getAmount()).isEqualTo(2);
    assertThat(Access.learned(player, SpellKind.BLINK)).isTrue();

    var duplicate = new PlayerItemConsumeEvent(player, book.asQuantity(1), EquipmentSlot.OFF_HAND);
    listener.onRead(duplicate);

    assertThat(duplicate.isCancelled()).isTrue();
    assertThat(inventory.getItemInOffHand().getAmount()).isOne();
  }

  @Test
  void staleConsumeEventDoesNotTeachOrConsumeASpareBook() {
    var player = harness.server.addPlayer();
    var book = items.book("blink", 1).orElseThrow();
    player.getInventory().setItemInMainHand(book);

    listener.onRead(new PlayerItemConsumeEvent(player, book, EquipmentSlot.OFF_HAND));

    assertThat(Access.learned(player, SpellKind.BLINK)).isFalse();
    assertThat(player.getInventory().getItemInMainHand()).isEqualTo(book);
  }

  @Test
  void anotherPluginsVetoPreventsLearningAndKeepsTheBook() {
    var player = harness.server.addPlayer();
    var book = items.book("blink", 1).orElseThrow();
    player.getInventory().setItemInMainHand(book);
    harness.server.getPluginManager().registerEvents(listener, harness.plugin);
    harness.server.getPluginManager().registerEvents(new Veto(), harness.plugin);

    var event = new PlayerItemConsumeEvent(player, book, EquipmentSlot.HAND);
    harness.server.getPluginManager().callEvent(event);

    assertThat(event.isCancelled()).isTrue();
    assertThat(Access.learned(player, SpellKind.BLINK)).isFalse();
    assertThat(player.getInventory().getItemInMainHand()).isEqualTo(book);
  }

  static final class Veto implements Listener {
    @EventHandler(priority = EventPriority.HIGHEST)
    void veto(PlayerItemConsumeEvent event) {
      event.setCancelled(true);
    }
  }
}
