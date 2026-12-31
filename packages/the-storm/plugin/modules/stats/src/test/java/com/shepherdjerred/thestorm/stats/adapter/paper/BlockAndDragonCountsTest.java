package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import java.time.Instant;
import java.util.Map;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.damage.DamageSource;
import org.bukkit.entity.EnderDragon;
import org.bukkit.entity.Player;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.persistence.PersistentDataContainerMock;

final class BlockAndDragonCountsTest {

  private final GameCounters counters = new GameCounters(() -> Instant.EPOCH);
  private BlockAndDragonCounts listener;
  private Player player;
  private World world;

  @BeforeEach
  void start() {
    var server = MockBukkit.mock();
    world = server.addSimpleWorld("world");
    player = server.addPlayer("alice");
    listener = new BlockAndDragonCounts(counters);
    counters.drain();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private Map.Entry<GameCounters.Cell, Long> counted(
      GameCounter counter, String subkey, long count) {
    return Map.entry(new GameCounters.Cell(counter, subkey, "world", Instant.EPOCH), count);
  }

  private EnderDragon dragon() {
    var dragon = mock(EnderDragon.class);
    var data = new PersistentDataContainerMock();
    when(dragon.getPersistentDataContainer()).thenReturn(data);
    when(dragon.getWorld()).thenReturn(world);
    return dragon;
  }

  private void hit(EnderDragon dragon, Player by) {
    var source = mock(DamageSource.class);
    when(source.getCausingEntity()).thenReturn(by);
    var event = mock(EntityDamageByEntityEvent.class);
    when(event.getEntity()).thenReturn(dragon);
    when(event.getDamageSource()).thenReturn(source);
    listener.onDamage(event);
  }

  private void die(EnderDragon dragon) {
    var event = mock(EntityDeathEvent.class);
    when(event.getEntity()).thenReturn(dragon);
    listener.onDeath(event);
  }

  private void place(Player by) {
    var event = mock(BlockPlaceEvent.class);
    when(event.getPlayer()).thenReturn(by);
    listener.onPlace(event);
  }

  @Test
  void placedAndBrokenBlocksAreCountedByWorld() {
    place(player);
    place(player);
    listener.onBreak(new BlockBreakEvent(mock(Block.class), player));

    assertThat(counters.drain().counts())
        .containsOnly(
            counted(GameCounter.BLOCKS, "placed", 2), counted(GameCounter.BLOCKS, "broken", 1));
  }

  @Test
  void npcsAreNotCounted() {
    var npc = mock(Player.class);
    when(npc.hasMetadata("NPC")).thenReturn(true);

    place(npc);
    hit(dragon(), npc);

    assertThat(counters.drain().counts()).isEmpty();
  }

  @Test
  void aDragonFightStartsOnceAndIsWonWhenThatDragonDies() {
    var dragon = dragon();
    hit(dragon, player);
    hit(dragon, player);
    die(dragon);
    die(dragon());

    assertThat(counters.drain().counts())
        .containsOnly(
            counted(GameCounter.DRAGON_FIGHTS, "started", 1),
            counted(GameCounter.DRAGON_FIGHTS, "won", 1));
  }
}
