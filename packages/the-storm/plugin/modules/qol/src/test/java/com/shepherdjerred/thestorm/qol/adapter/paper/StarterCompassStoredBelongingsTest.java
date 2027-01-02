package com.shepherdjerred.thestorm.qol.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.snapshot.StoredBelongings;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.qol.app.QolStore;
import java.util.HashSet;
import java.util.UUID;
import org.bukkit.Material;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class StarterCompassStoredBelongingsTest {

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void aPlayerWhoseBelongingsAreStoredGetsNoCompassUntilTheyAreBack() {
    var player = MockBukkit.mock().addPlayer();
    var stored = new HashSet<UUID>();
    var services = new Services();
    services.provide(StoredBelongings.class, stored::contains);
    var context = mock(ModuleContext.class);
    when(context.services()).thenReturn(services);
    var compass = new StarterCompass(context, mock(QolStore.class), new SealedWorlds());

    stored.add(player.getUniqueId());
    compass.loaded(player, 2, false);
    assertThat(player.getInventory().contains(Material.COMPASS)).isFalse();

    stored.clear();
    compass.reconcile(player);
    assertThat(player.getInventory().contains(Material.COMPASS)).isTrue();
  }
}
