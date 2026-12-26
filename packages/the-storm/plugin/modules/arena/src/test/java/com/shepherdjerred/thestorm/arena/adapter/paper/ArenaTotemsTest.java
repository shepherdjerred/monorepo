package com.shepherdjerred.thestorm.arena.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.Optional;
import org.bukkit.Material;
import org.bukkit.event.entity.EntityResurrectEvent;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class ArenaTotemsTest {

  private final Arenas arenas = mock(Arenas.class);
  private final ArenaRunner runner = mock(ArenaRunner.class);
  private PlayerMock alice;

  @BeforeEach
  void start() {
    alice = MockBukkit.mock().addPlayer("Alice");
    alice.getInventory().setItem(20, ItemStack.of(Material.TOTEM_OF_UNDYING));
    when(arenas.of(alice.getUniqueId())).thenReturn(Optional.of(runner));
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void aCarriedTotemSavesAFighterOnce() {
    when(runner.isFighter(alice.getUniqueId())).thenReturn(true);

    assertThat(dies()).isFalse();
    assertThat(alice.getInventory().contains(Material.TOTEM_OF_UNDYING)).isFalse();
    assertThat(dies()).isTrue();
  }

  @Test
  void outsideAFightATotemStillHasToBeHeld() {
    assertThat(dies()).isTrue();
    assertThat(alice.getInventory().contains(Material.TOTEM_OF_UNDYING)).isTrue();
  }

  /** Paper's call when no totem is held: cancelled unless a listener allows it. */
  private boolean dies() {
    var event = new EntityResurrectEvent(alice, null);
    event.setCancelled(true);
    new ArenaTotems(arenas).onResurrect(event);
    return event.isCancelled();
  }
}
