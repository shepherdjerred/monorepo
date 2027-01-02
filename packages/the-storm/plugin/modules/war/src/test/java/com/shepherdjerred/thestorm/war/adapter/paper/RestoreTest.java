package com.shepherdjerred.thestorm.war.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.Component;
import org.bukkit.ExplosionResult;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.block.Chest;
import org.bukkit.block.Sign;
import org.bukkit.block.data.type.Stairs;
import org.bukkit.block.sign.Side;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.TNTPrimed;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

final class RestoreTest {

  private static final int Y = 40;

  /** Long enough for every pass over one chunk. */
  private static final int TICKS = 200;

  @TempDir private Path directory;

  private Grounds grounds;
  private ServerMock server;
  private WorldMock world;
  private ModuleContext context;
  private ChunkTickets tickets;
  private final Owed owed = new Owed();

  @BeforeEach
  void start() {
    grounds = new Grounds(directory);
    server = grounds.server;
    world = grounds.world;
    context = grounds.context;
    tickets = grounds.tickets;
  }

  @AfterEach
  void stop() {
    grounds.close();
  }

  /** The chunk at the origin, copied. MockBukkit cannot list a chunk's contents, so name them. */
  private Restore copied(Block... holding) {
    var restore =
        new Restore(
            new Restore.Plot(
                context,
                world,
                new WarConfig.Area(new Tile(0, 0), new Tile(0, 0)),
                chunk -> List.of(holding).stream().map(Block::getState).toList()),
            owed);
    var copy = restore.copy();
    server.getScheduler().performTicks(5);
    assertThat(copy).isCompleted();
    return restore;
  }

  private Block block(int x, int z) {
    return world.getBlockAt(x, Y, z);
  }

  private static void set(Block block, Material material) {
    block.setType(material);
  }

  @Test
  void everyBlockComesBackAsItWas() {
    var stairs = (Stairs) Material.OAK_STAIRS.createBlockData();
    stairs.setFacing(org.bukkit.block.BlockFace.WEST);
    stairs.setShape(Stairs.Shape.INNER_LEFT);
    block(1, 1).setBlockData(stairs);
    set(block(2, 2), Material.SAND);
    var restore = copied();
    set(block(1, 1), Material.AIR);
    set(block(2, 2), Material.WATER);
    set(block(3, 3), Material.COBBLESTONE);
    world.getBlockAt(3, 47, 3).setType(Material.WATER);

    var done = restore.restore();
    server.getScheduler().performTicks(TICKS);

    assertThat(done).isCompleted();
    assertThat(block(1, 1).getBlockData()).isEqualTo(stairs);
    assertThat(block(2, 2).getType()).isEqualTo(Material.SAND);
    assertThat(block(3, 3).getType()).isEqualTo(Material.AIR);
    assertThat(world.getBlockAt(3, 47, 3).getType()).isEqualTo(Material.AIR);
  }

  @Test
  void aBrokenChestComesBackFullAndASignWithItsText() {
    var chest = block(4, 4);
    set(chest, Material.CHEST);
    fill(chest);
    var sign = block(5, 5);
    set(sign, Material.OAK_SIGN);
    var words = (Sign) sign.getState();
    words.getSide(Side.FRONT).line(0, Component.text("Keep out"));
    words.update(true, false);
    var restore = copied(chest, sign);
    set(chest, Material.AIR);
    set(sign, Material.AIR);

    restore.restoreNow();

    assertThat(contents(chest)).isEqualTo(new ItemStack(Material.DIAMOND, 3));
    assertThat(((Sign) sign.getState()).getSide(Side.FRONT).line(0))
        .isEqualTo(Component.text("Keep out"));
  }

  @Test
  void aChestBrokenAndBuiltAgainIsFilledToo() {
    var chest = block(4, 4);
    set(chest, Material.CHEST);
    fill(chest);
    var restore = copied(chest);
    set(chest, Material.AIR);
    set(chest, Material.CHEST);

    var done = restore.restore();
    server.getScheduler().performTicks(TICKS);

    assertThat(done).isCompleted();
    assertThat(contents(chest)).isEqualTo(new ItemStack(Material.DIAMOND, 3));
  }

  private static void fill(Block block) {
    var chest = (Chest) block.getState();
    chest.getSnapshotInventory().setItem(0, new ItemStack(Material.DIAMOND, 3));
    chest.update(true, false);
  }

  private static @Nullable ItemStack contents(Block block) {
    BlockState state = block.getState();
    return ((Chest) state).getSnapshotInventory().getItem(0);
  }

  @Test
  void whatIsStillFlyingOrFallingGoes() {
    var restore = copied();
    var at = new Location(world, 8, Y, 8);
    var arrow = world.spawn(at, Arrow.class);
    var tnt = world.spawn(at, TNTPrimed.class);
    var elsewhere = world.spawn(new Location(world, 100, Y, 8), Arrow.class);
    var cow = world.spawnEntity(at, EntityType.COW);

    restore.restoreNow();

    assertThat(arrow.isValid()).isFalse();
    assertThat(tnt.isValid()).isFalse();
    assertThat(elsewhere.isValid()).isTrue();
    assertThat(cow.isValid()).isTrue();
  }

  private boolean flows() {
    var event = new BlockFromToEvent(block(1, 1), block(2, 1));
    server.getPluginManager().callEvent(event);
    return !event.isCancelled();
  }

  @Test
  void waterStandsStillOnlyWhileTheGroundIsPutBack() {
    set(block(1, 1), Material.STONE);
    var restore = copied();
    set(block(1, 1), Material.WATER);
    assertThat(flows()).isTrue();

    var done = restore.restore();
    server.getScheduler().performTicks(3);
    assertThat(done).isNotCompleted();
    assertThat(flows()).isFalse();
    server.getScheduler().performTicks(TICKS);

    assertThat(done).isCompleted();
    assertThat(flows()).isTrue();
  }

  /** Something that moves while the ground settles is caught by the next look. */
  @Test
  void aBlockThatChangesAfterItWasPutBackIsPutBackAgain() {
    set(block(1, 1), Material.STONE);
    var restore = copied();
    set(block(1, 1), Material.AIR);

    var done = restore.restore();
    server.getScheduler().performTicks(10);
    assertThat(block(1, 1).getType()).isEqualTo(Material.STONE);
    set(block(1, 1), Material.GRAVEL);
    server.getScheduler().performTicks(TICKS);

    assertThat(done).isCompleted();
    assertThat(block(1, 1).getType()).isEqualTo(Material.STONE);
  }

  @Test
  void aServerStoppingHalfwayThroughStillGetsItsTownBack() {
    for (var x = 0; x < 16; x++) set(block(x, 1), Material.STONE);
    var restore = copied();
    for (var x = 0; x < 16; x++) set(block(x, 1), Material.AIR);

    var done = restore.restore();
    server.getScheduler().performTicks(1);
    restore.restoreNow();

    for (var x = 0; x < 16; x++) assertThat(block(x, 1).getType()).isEqualTo(Material.STONE);
    assertThat(tickets.holds(world, 0, 0)).isZero();
    server.getScheduler().performTicks(TICKS);
    assertThat(done).isCompleted();
  }

  /** What a block next to the ground was attached to may have been on it. */
  @Test
  void blocksJustOutsideTheGroundComeBackToo() {
    set(block(16, 1), Material.TORCH);
    var restore = copied();
    assertThat(restore.plot().covers(block(16, 1))).isFalse();
    set(block(16, 1), Material.AIR);

    restore.restoreNow();

    assertThat(block(16, 1).getType()).isEqualTo(Material.TORCH);
  }

  @Test
  void aBlockThatWillNotStayIsStillOwedByTheNextWar() {
    set(block(1, 1), Material.STONE);
    var first = copied();
    var stubborn =
        server
            .getScheduler()
            .runTaskTimer(context.plugin(), () -> set(block(1, 1), Material.GRAVEL), 1, 1);
    var gaveUp = first.restore();
    server.getScheduler().performTicks(1_000);
    stubborn.cancel();
    assertThat(gaveUp).isCompleted();
    set(block(1, 1), Material.GRAVEL);

    var second = copied();
    var done = second.restore();
    server.getScheduler().performTicks(TICKS);

    assertThat(done).isCompleted();
    assertThat(block(1, 1).getType()).isEqualTo(Material.STONE);

    // Once it is back, later changes to it are its own.
    set(block(1, 1), Material.DIRT);
    copied().restoreNow();
    assertThat(block(1, 1).getType()).isEqualTo(Material.DIRT);
  }

  @Test
  void nothingWorksOnTheGroundWhileItIsPutBack() {
    var restore = copied();
    assertThat(moves()).isEqualTo(new Moves(true, true, 1));
    var done = restore.restore();
    server.getScheduler().performTicks(3);
    assertThat(moves()).isEqualTo(new Moves(false, false, 0));
    server.getScheduler().performTicks(TICKS);
    assertThat(done).isCompleted();
    assertThat(moves()).isEqualTo(new Moves(true, true, 1));
  }

  /** What happens to a piston, a hopper and the blocks in reach of a blast. */
  private record Moves(boolean piston, boolean hopper, int blasted) {}

  private Moves moves() {
    var plugins = server.getPluginManager();
    var piston = new BlockPistonExtendEvent(block(1, 1), List.of(block(2, 1)), BlockFace.EAST);
    plugins.callEvent(piston);
    set(block(6, 6), Material.CHEST);
    var chest = ((Chest) block(6, 6).getState()).getInventory();
    var hopper = new InventoryMoveItemEvent(chest, new ItemStack(Material.DIRT), chest, true);
    plugins.callEvent(hopper);
    var blasted = new ArrayList<>(List.of(block(3, 3)));
    plugins.callEvent(
        new BlockExplodeEvent(
            block(4, 4), block(4, 4).getState(), blasted, 1, ExplosionResult.DESTROY));
    return new Moves(!piston.isCancelled(), !hopper.isCancelled(), blasted.size());
  }

  @Test
  void onlyLavaIsWaitedForLonger() {
    var restore = copied();
    set(block(1, 1), Material.LAVA);
    var done = restore.restore();
    server.getScheduler().performTicks(120);
    assertThat(done).isNotCompleted();
    server.getScheduler().performTicks(TICKS);
    assertThat(done).isCompleted();

    var dry = copied();
    set(block(1, 1), Material.DIRT);
    var sooner = dry.restore();
    server.getScheduler().performTicks(120);
    assertThat(sooner).isCompleted();
  }

  @Test
  void theGroundIsHeldLoadedFromTheCopyToTheEnd() {
    var restore = copied();
    assertThat(tickets.holds(world, 0, 0)).isEqualTo(1);
    var done = restore.restore();
    server.getScheduler().performTicks(TICKS);
    assertThat(done).isCompleted();
    assertThat(tickets.holds(world, 0, 0)).isZero();
  }
}
