package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Zombie;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.plugin.PluginDescriptionFile;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** A real cast, through the enabled module, reaches the spell hit counter. */
final class SpellHitWiringTest {

  @TempDir Path directory;

  /** MockBukkit has no line of sight; this player sees everything. */
  private static final class SeeingPlayer extends PlayerMock {
    SeeingPlayer(ServerMock server) {
      super(server, "seer", UUID.randomUUID());
    }

    @Override
    public boolean hasLineOfSight(Entity other) {
      return true;
    }
  }

  /** Casting is refused until the stored state has loaded, off the main thread. */
  private static void readUntilCastingOpens(
      ServerMock server, SpellScrolls scrolls, PlayerMock player) {
    var deadline = System.nanoTime() + Duration.ofSeconds(10).toNanos();
    while (System.nanoTime() < deadline) {
      var scroll = scrolls.scroll("roar", 1).orElseThrow();
      player.getInventory().setItemInMainHand(scroll);
      var read = new PlayerItemConsumeEvent(player, scroll, EquipmentSlot.HAND);
      server.getPluginManager().callEvent(read);
      if (!read.isCancelled()) {
        return;
      }
      server.getScheduler().performOneTick();
      Thread.onSpinWait();
    }
    fail("casting never opened");
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void aCastThatReachesAMonsterIsCountedAsAHit() {
    var server = MockBukkit.mock();
    var world = server.addSimpleWorld("world");
    SpellsTestPlugin.directory = directory;
    var plugin =
        MockBukkit.loadWith(
            SpellsTestPlugin.class,
            new PluginDescriptionFile("TheStorm", "test", SpellsTestPlugin.class.getName()));
    var player = new SeeingPlayer(server);
    server.addPlayer(player);
    world.spawn(player.getLocation(), Zombie.class);
    var counters = plugin.services.require(GameCounters.class);
    counters.drain();

    readUntilCastingOpens(server, plugin.services.require(SpellScrolls.class), player);

    assertThat(counters.drain().counts())
        .containsEntry(
            new GameCounters.Cell(GameCounter.SPELL_HITS, "roar", "world", Instant.EPOCH), 1L);
  }
}
