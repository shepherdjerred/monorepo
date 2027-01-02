package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.compute.ComputePool;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.map.UnknownBlockStateException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.Set;
import java.util.concurrent.Executor;
import org.bukkit.ExplosionResult;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.WorldCreator;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.Bisected;
import org.bukkit.block.data.type.Door;
import org.bukkit.entity.TNTPrimed;
import org.bukkit.event.Event;
import org.bukkit.event.HandlerList;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockRedstoneEvent;
import org.bukkit.event.block.FluidLevelChangeEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

/** The bots' blocks follow the world's, by event and by looking. */
final class LiveWorldFeedTest {

  private static final int TOP = 8;
  private static final List<Cell> CHUNKS = List.of(new Cell(0, 0), new Cell(1, 0));

  /** Work handed to the pool, run only when a test says so. */
  private final Queue<Runnable> pool = new ArrayDeque<>();

  private ServerMock server;
  private WorldMock world;
  private LiveWorldFeed feed;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    world = new WorldMock(new WorldCreator("field"));
    server.addWorld(world);
    for (var x = 0; x < 32; x++) {
      for (var z = 0; z < 16; z++) {
        for (var y = 0; y < 5; y++) world.getBlockAt(x, y, z).setType(Material.STONE);
        for (var y = 5; y <= TOP; y++) world.getBlockAt(x, y, z).setType(Material.AIR);
      }
    }
    var compute =
        new ComputePool() {
          @Override
          public Executor executor() {
            return pool::add;
          }

          @Override
          public void close() {}
        };
    var plugin = MockBukkit.createMockPlugin();
    feed =
        new LiveWorldFeed(
            new LiveWorldFeed.Host(plugin, compute, Runnable::run, plugin.getComponentLogger()),
            world,
            survey(),
            CHUNKS);
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private BlockView survey() {
    var chunks =
        Map.of(
            CHUNKS.getFirst(), world.getChunkAt(0, 0).getChunkSnapshot(false, false, false),
            CHUNKS.getLast(), world.getChunkAt(1, 0).getChunkSnapshot(false, false, false));
    return ChunkBlocks.read(
        chunks, new GridBounds(new BlockPos(0, 0, 0), 32, TOP + 1, 16), new BlockStates());
  }

  private void call(Event event) {
    server.getPluginManager().callEvent(event);
  }

  private void look() {
    while (!pool.isEmpty()) pool.remove().run();
  }

  private org.bukkit.block.Block block(BlockPos cell) {
    return world.getBlockAt(cell.x(), cell.y(), cell.z());
  }

  @Test
  void aBlastIsReadAfterItsBlocksAreGone() {
    var middle = new BlockPos(15, 4, 7);
    var hole = List.of(middle, middle.offset(1, 0, 0), middle.down());
    var before = feed.now();
    var event =
        new BlockExplodeEvent(
            block(middle),
            block(middle).getState(),
            new ArrayList<>(hole.stream().map(this::block).toList()),
            1,
            ExplosionResult.DESTROY);
    call(event);
    hole.forEach(cell -> block(cell).setType(Material.AIR));
    assertThat(feed.now()).isSameAs(before);
    feed.tick(Set.of());
    for (var cell : hole) {
      assertThat(feed.now().at(cell)).isEqualTo(Block.AIR);
      assertThat(before.at(cell)).isEqualTo(Block.SOLID);
    }
    assertThat(feed.now().changedSince(before.revision())).hasSize(2);
  }

  @Test
  void aCancelledEventChangesNothing() {
    var cell = new BlockPos(3, 4, 3);
    var event = new BlockBreakEvent(block(cell), server.addPlayer());
    event.setCancelled(true);
    call(event);
    block(cell).setType(Material.AIR);
    feed.tick(Set.of());
    assertThat(feed.now().at(cell)).isEqualTo(Block.SOLID);
  }

  @Test
  void aChangeNobodyAnnouncedIsFoundByLooking() {
    var cell = new BlockPos(20, 5, 9);
    block(cell).setType(Material.STONE);
    feed.tick(Set.of());
    look();
    assertThat(feed.now().at(cell)).isEqualTo(Block.AIR);
    feed.tick(Set.of());
    assertThat(feed.now().at(cell)).isEqualTo(Block.SOLID);
  }

  /** What was found missing may have changed again while it was being compared. */
  @Test
  void whatLookingFindsIsReadAgainRatherThanBelieved() {
    var cell = new BlockPos(20, 5, 9);
    block(cell).setType(Material.STONE);
    feed.tick(Set.of());
    block(cell).setType(Material.WATER);
    look();
    feed.tick(Set.of());
    assertThat(feed.now().at(cell)).isEqualTo(Block.WATER);
  }

  @Test
  void aStateTheTableLacksIsAnErrorThatNamesIt() {
    var cell = new BlockPos(2, 4, 2);
    call(new BlockBreakEvent(block(cell), server.addPlayer()));
    block(cell).setType(Material.SNIFFER_EGG);
    assertThatThrownBy(() -> feed.tick(Set.of()))
        .isInstanceOf(UnknownBlockStateException.class)
        .hasMessageContaining("minecraft:sniffer_egg");
  }

  @Test
  void aStateTheTableLacksIsAnErrorWhenNobodyAnnouncedItEither() {
    block(new BlockPos(2, 4, 2)).setType(Material.SNIFFER_EGG);
    feed.tick(Set.of());
    look();
    assertThatThrownBy(() -> feed.tick(Set.of())).isInstanceOf(UnknownBlockStateException.class);
  }

  @Test
  void aBlockAPistonIsMovingIsReadOnceItArrives() {
    var cell = new BlockPos(6, 4, 6);
    call(new BlockBreakEvent(block(cell), server.addPlayer()));
    block(cell).setType(Material.MOVING_PISTON);
    feed.tick(Set.of());
    assertThat(feed.now().at(cell)).isEqualTo(Block.SOLID);
    block(cell).setType(Material.WATER);
    feed.tick(Set.of());
    assertThat(feed.now().at(cell)).isEqualTo(Block.WATER);
  }

  /** Ticks without looking over any chunk, and says what the bots then take {@code cell} for. */
  private Block next(BlockPos cell) {
    feed.tick(Set.of());
    return feed.now().at(cell);
  }

  @Test
  void aBlastOfTntIsReadAfterItsBlocksAreGone() {
    var cell = new BlockPos(5, 4, 5);
    var at = new Location(world, 5.5, 5, 5.5);
    var tnt = world.spawn(at, TNTPrimed.class);
    var blocks = new ArrayList<>(List.of(block(cell)));
    call(new EntityExplodeEvent(tnt, at, blocks, 1, ExplosionResult.DESTROY));
    block(cell).setType(Material.AIR);
    assertThat(next(cell)).isEqualTo(Block.AIR);
  }

  @Test
  void waterIsReadWhereItRunsToAndWhereItDries() {
    var cell = new BlockPos(7, 5, 7);
    call(new BlockFromToEvent(block(cell.offset(-1, 0, 0)), block(cell)));
    block(cell).setType(Material.WATER);
    assertThat(next(cell)).isEqualTo(Block.WATER);
    call(new FluidLevelChangeEvent(block(cell), Material.AIR.createBlockData()));
    block(cell).setType(Material.AIR);
    assertThat(next(cell)).isEqualTo(Block.AIR);
  }

  @Test
  void aBlockThatFallsIsReadWhereItWasAndWhereItLands() {
    var from = new BlockPos(11, 8, 3);
    var to = new BlockPos(11, 5, 3);
    block(from).setType(Material.SAND);
    feed.changing(block(from));
    assertThat(next(from)).isEqualTo(Block.SOLID);
    var sand = world.spawn(new Location(world, 11.5, 8, 3.5), TNTPrimed.class);
    call(new EntityChangeBlockEvent(sand, block(from), Material.AIR.createBlockData()));
    block(from).setType(Material.AIR);
    assertThat(next(from)).isEqualTo(Block.AIR);
    call(new EntityChangeBlockEvent(sand, block(to), Material.SAND.createBlockData()));
    block(to).setType(Material.SAND);
    assertThat(next(to)).isEqualTo(Block.SOLID);
  }

  @Test
  void aBlockOurOwnCodeNamesIsReadNextTick() {
    var cell = new BlockPos(20, 5, 9);
    block(cell).setType(Material.DISPENSER);
    feed.changing(block(cell));
    assertThat(next(cell)).isEqualTo(Block.SOLID);
  }

  /** A bot's click is an ordinary one to the server, so its doors need nobody to name them. */
  @Test
  void aDoorABotOpensOrShutsIsReadNextTick() {
    var low = new BlockPos(13, 5, 9);
    for (var half : Bisected.Half.values()) {
      var door = (Door) Material.OAK_DOOR.createBlockData();
      door.setHalf(half);
      block(half == Bisected.Half.BOTTOM ? low : low.up()).setBlockData(door);
    }
    feed.changing(block(low));
    assertThat(next(low).shape()).isEqualTo(BlockShape.DOOR);
    var bot = server.addPlayer();
    assertThat(WoodenDoors.set(bot, block(low), BlockFace.EAST, true)).isTrue();
    assertThat(next(low).shape()).isEqualTo(BlockShape.PASSABLE);
    assertThat(feed.now().at(low.up()).shape()).isEqualTo(BlockShape.PASSABLE);
    assertThat(WoodenDoors.set(bot, block(low.up()), BlockFace.EAST, false)).isTrue();
    assertThat(next(low).shape()).isEqualTo(BlockShape.DOOR);
    assertThat(feed.now().at(low.up()).shape()).isEqualTo(BlockShape.DOOR);
  }

  @Test
  void aTrapdoorThatIsSwitchedIsReadAgain() {
    var cell = new BlockPos(9, 5, 9);
    block(cell).setType(Material.OAK_TRAPDOOR);
    call(new BlockRedstoneEvent(block(cell), 0, 15));
    feed.tick(Set.of());
    assertThat(feed.now().at(cell).shape()).isEqualTo(BlockShape.SLAB_BOTTOM);
  }

  @Test
  void aClosedFeedListensNoMore() {
    var plugin = server.getPluginManager().getPlugins()[0];
    assertThat(HandlerList.getRegisteredListeners(plugin)).isNotEmpty();
    feed.tick(Set.of());
    feed.close();
    look();
    assertThat(HandlerList.getRegisteredListeners(plugin)).isEmpty();
  }
}
