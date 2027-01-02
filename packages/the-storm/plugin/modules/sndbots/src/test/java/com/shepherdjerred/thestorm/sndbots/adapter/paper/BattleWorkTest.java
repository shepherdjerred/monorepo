package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.work.BreakTime;
import com.shepherdjerred.thestorm.sndbots.domain.work.Craft;
import com.shepherdjerred.thestorm.sndbots.domain.work.Crew;
import com.shepherdjerred.thestorm.sndbots.domain.work.Handiwork;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.WorldCreator;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Item;
import org.bukkit.entity.Player;
import org.bukkit.event.Cancellable;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

/** Bodies dig and build on the server, through its events and with the tools they carry. */
final class BattleWorkTest {

  private static final CombatantId ASH = new CombatantId(0);
  private static final CombatantId BIRCH = new CombatantId(1);
  private static final BlockPos WALL = new BlockPos(10, 5, 8);
  private static final int SWORD = 1;
  private static final int PICKAXE = 8;

  /** Blocks by what the tools of these tests do to them; the mock server does not know. */
  private static final class Mason implements Masonry {
    @Override
    public double perTick(BlockData data, Material tool) {
      var pickaxe = tool == Material.IRON_PICKAXE;
      return switch (data.getMaterial()) {
        case BEDROCK -> 0;
        case STONE, OBSIDIAN, CHEST -> BreakTime.perTick(1.5, pickaxe ? 6 : 1, pickaxe);
        default -> BreakTime.perTick(0.5, tool == Material.IRON_SHOVEL ? 6 : 1, true);
      };
    }

    @Override
    public double perTick(Block block, Player body) {
      return perTick(block.getBlockData(), body.getInventory().getItemInMainHand().getType());
    }

    @Override
    public boolean yields(BlockData data) {
      return data.getMaterial() == Material.AIR || data.getMaterial() == Material.WATER;
    }

    @Override
    public boolean holds(Material type) {
      return type == Material.CHEST;
    }

    @Override
    public void crack(Block block, double done, int by) {}

    @Override
    public void strike(Block block) {}

    @Override
    public void shatter(Block block) {}

    @Override
    public void settle(Block block) {}
  }

  /** What was broken and placed, and whether that is allowed. */
  static final class Law implements Listener {
    private final List<Block> touched = new ArrayList<>();
    private boolean forbids;

    private void judge(Block block, Cancellable event) {
      touched.add(block);
      event.setCancelled(forbids);
    }

    @EventHandler
    void dug(BlockBreakEvent event) {
      assertThat(event.isDropItems()).isFalse();
      judge(event.getBlock(), event);
    }

    @EventHandler
    void built(BlockPlaceEvent event) {
      judge(event.getBlock(), event);
    }
  }

  private final Law law = new Law();
  private WorldMock world;
  private FakeBodies bodies;
  private Makeup makeup;
  private BattleWork work;
  private UUID ash;
  private long tick;

  @BeforeEach
  void start() {
    ServerMock server = MockBukkit.mock();
    world = new WorldMock(new WorldCreator("field"));
    server.addWorld(world);
    for (var x = 0; x < 16; x++) {
      for (var z = 0; z < 16; z++) {
        world.getBlockAt(x, 4, z).setType(Material.STONE);
        for (var y = 5; y < 10; y++) world.getBlockAt(x, y, z).setType(Material.AIR);
      }
    }
    server.getPluginManager().registerEvents(law, MockBukkit.createMockPlugin());
    bodies = new FakeBodies(server);
    makeup = new Makeup(world);
    work = new BattleWork(new BattleWork.Parts(world, makeup, bodies, new Mason()));
    ash = bodies.create(Fixtures.personality("ash", "Ash_42", 0.5));
    bodies.spawn(ash, new Location(world, 8.5, 5, 8.5));
    work.begin(ash, new Craft.Self(ASH, "red"));
    var items = bodies.player(ash).getInventory();
    items.setItem(SWORD, new ItemStack(Material.IRON_SWORD));
    items.setItem(PICKAXE, new ItemStack(Material.IRON_PICKAXE));
    items.setItem(7, new ItemStack(Material.IRON_SHOVEL));
    items.setHeldItemSlot(SWORD);
    look();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private void look() {
    makeup.copied(new Cell(0, 0), world.getChunkAt(0, 0).getChunkSnapshot(false, false, false));
    work.look(
        List.of(
            new Crew.Member(ASH, "red", new Vec3(8.5, 5, 8.5)),
            new Crew.Member(BIRCH, "red", new Vec3(6.5, 5, 8.5))));
  }

  private Block put(Material type) {
    var block = world.getBlockAt(WALL.x(), WALL.y(), WALL.z());
    block.setType(type);
    look();
    return block;
  }

  private BlockWork plan() {
    return work.of(ASH).orElseThrow();
  }

  private int ticks() {
    return plan().breakTicks(WALL.x(), WALL.y(), WALL.z());
  }

  private void act(BodyCommand command, int ticks) {
    for (var n = 0; n < ticks; n++) work.tick(ash, List.of(command), tick++);
  }

  private int held() {
    return bodies.player(ash).getInventory().getHeldItemSlot();
  }

  @Test
  void stoneBreaksWithThePickaxeInTheTimeTheSearchIsTold() {
    var block = put(Material.STONE);
    assertThat(ticks()).isEqualTo(8);

    act(new BodyCommand.Break(WALL), 7);
    assertThat(block.getType()).isEqualTo(Material.STONE);
    assertThat(held()).isEqualTo(PICKAXE);

    act(new BodyCommand.Break(WALL), 1);
    assertThat(block.getType()).isEqualTo(Material.AIR);
    assertThat(held()).isEqualTo(SWORD);
    assertThat(law.touched).containsExactly(block);
    assertThat(world.getEntitiesByClass(Item.class)).isEmpty();
    assertThat(plan().blocks()).isEqualTo(Handiwork.SUPPLY + 1);
  }

  @Test
  void everyMaterialHasItsTool() {
    put(Material.DIRT);
    assertThat(ticks()).isEqualTo(3);
    act(new BodyCommand.Break(WALL), 1);
    assertThat(held()).isEqualTo(7);
  }

  @Test
  void someBlocksAreSolid() {
    for (var type : List.of(Material.BEDROCK, Material.OBSIDIAN, Material.CHEST)) {
      var block = put(type);
      assertThat(ticks()).as("%s", type).isEqualTo(BlockWork.UNBREAKABLE);
      act(new BodyCommand.Break(WALL), 200);
      assertThat(block.getType()).isEqualTo(type);
    }
    assertThat(law.touched).isEmpty();
    assertThat(held()).isEqualTo(SWORD);
  }

  @Test
  void theBlockAFriendStandsOnStays() {
    act(new BodyCommand.Break(new BlockPos(6, 4, 8)), 20);
    assertThat(world.getBlockAt(6, 4, 8).getType()).isEqualTo(Material.STONE);
    assertThat(plan().mayBreak(6, 4, 8)).isFalse();
  }

  @Test
  void whatTheServerForbidsIsNotAskedForAgain() {
    var block = put(Material.STONE);
    law.forbids = true;
    act(new BodyCommand.Break(WALL), 40);
    act(new BodyCommand.Place(WALL.up()), 10);
    assertThat(block.getType()).isEqualTo(Material.STONE);
    assertThat(block.getRelative(0, 1, 0).getType()).isEqualTo(Material.AIR);
    assertThat(law.touched).hasSize(2);
    assertThat(ticks()).isEqualTo(BlockWork.UNBREAKABLE);
    assertThat(plan().mayPlace(WALL.x(), WALL.y() + 1, WALL.z())).isFalse();
    assertThat(plan().blocks()).isEqualTo(Handiwork.SUPPLY);
  }

  @Test
  void aBlockGoesAgainstAnotherAndNotIntoABody() {
    act(new BodyCommand.Place(new BlockPos(8, 8, 5)), 1);
    act(new BodyCommand.Place(new BlockPos(8, 5, 8)), 1);
    assertThat(law.touched).isEmpty();
    act(new BodyCommand.Place(WALL), 1);
    assertThat(world.getBlockAt(10, 5, 8).getType()).isEqualTo(Material.COBBLESTONE);
    assertThat(plan().blocks()).isEqualTo(Handiwork.SUPPLY - 1);
    assertThat(held()).isEqualTo(SWORD);
  }

  @Test
  void nobodyPlansToDigWhatHasNotBeenReadYet() {
    assertThat(plan().breakTicks(40, 4, 8)).isEqualTo(BlockWork.UNBREAKABLE);
    assertThat(plan().breakTicks(8, 9999, 8)).isEqualTo(BlockWork.UNBREAKABLE);
    assertThat(plan().mayPlace(40, 5, 8)).isFalse();
  }

  @Test
  void theDeadDoNoWork() {
    put(Material.STONE);
    act(new BodyCommand.Break(WALL), 3);
    work.look(List.of());
    assertThat(work.of(ASH)).isEmpty();
    assertThat(held()).isEqualTo(SWORD);
  }
}
