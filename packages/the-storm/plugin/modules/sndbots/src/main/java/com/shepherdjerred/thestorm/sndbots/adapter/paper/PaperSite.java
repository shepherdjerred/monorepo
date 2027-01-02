package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.work.Craft;
import com.shepherdjerred.thestorm.sndbots.domain.work.Handiwork;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.Waterlogged;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.util.BoundingBox;

/**
 * The server's world as one body digs and builds in it. Whatever it changes goes through the
 * ordinary events, which rules may deny and the live copy of the battlefield hears. Main thread
 * only, except for what {@link Craft.Ground} asks.
 */
final class PaperSite implements Handiwork.Site<BlockData>, Craft.Ground {

  /** What bodies build with, whatever it was they dug. */
  private static final Material BUILT = Material.COBBLESTONE;

  private static final List<BlockFace> FACES =
      List.of(
          BlockFace.DOWN,
          BlockFace.UP,
          BlockFace.NORTH,
          BlockFace.SOUTH,
          BlockFace.WEST,
          BlockFace.EAST);

  private final BattleWork work;
  private final UUID bot;
  private final Craft.Self self;
  private volatile Toolbox tools;

  /** The slot in hand before a tool was, and the tool's. */
  private record Swap(int before, int tool) {}

  private Optional<Swap> swap = Optional.empty();

  PaperSite(BattleWork work, UUID bot, Craft.Self self) {
    this.work = work;
    this.bot = bot;
    this.self = self;
    tools = new Toolbox(work.parts().masonry(), Set.of());
  }

  void tools(Toolbox carried) {
    tools = carried;
  }

  private Player body() {
    return work.body(bot).orElseThrow();
  }

  private Block block(BlockPos cell) {
    return work.parts().world().getBlockAt(cell.x(), cell.y(), cell.z());
  }

  @Override
  public BlockData at(BlockPos cell) {
    return block(cell).getBlockData();
  }

  @Override
  public boolean breakable(BlockPos cell) {
    return ticks(cell, at(cell)) != BlockWork.UNBREAKABLE
        && !work.crew().bears(cell, self.id(), self.side());
  }

  private int ticks(BlockPos cell, BlockData data) {
    return work.refused().contains(cell) || !work.breakable(data)
        ? BlockWork.UNBREAKABLE
        : tools.best(data).ticks();
  }

  @Override
  public double wield(BlockPos cell) {
    var body = body();
    var block = block(cell);
    var tool = tools.best(block.getBlockData()).tool();
    var held = body.getInventory().getHeldItemSlot();
    if (tool != Material.AIR && body.getInventory().getItemInMainHand().getType() != tool) {
      var slot = Toolbox.slot(body, tool);
      swap = Optional.of(new Swap(swap.map(Swap::before).orElse(held), slot));
      work.parts().bodies().selectSlot(bot, slot);
    }
    return work.parts().masonry().perTick(block, body);
  }

  @Override
  public void rest() {
    var changed = swap;
    swap = Optional.empty();
    if (changed.isEmpty()) return;
    var hands = changed.orElseThrow();
    // Unless it has something else in hand by now.
    work.body(bot)
        .filter(body -> body.getInventory().getHeldItemSlot() == hands.tool())
        .ifPresent(body -> work.parts().bodies().selectSlot(bot, hands.before()));
  }

  @Override
  public void strike(BlockPos cell, boolean aloud) {
    work.parts().bodies().swing(bot);
    if (aloud) work.parts().masonry().strike(block(cell));
  }

  @Override
  public void crack(BlockPos cell, double done) {
    // Each body needs a number of its own, or one's crack would wipe out another's.
    work.parts().masonry().crack(block(cell), done, bot.hashCode());
  }

  @Override
  public boolean take(BlockPos cell) {
    var block = block(cell);
    var event = new BlockBreakEvent(block, body());
    event.setDropItems(false);
    event.setExpToDrop(0);
    if (!event.callEvent()) {
      work.refused().add(cell);
      return false;
    }
    work.parts().masonry().shatter(block);
    var wet = block.getBlockData() instanceof Waterlogged soaked && soaked.isWaterlogged();
    block.setType(wet ? Material.WATER : Material.AIR);
    return true;
  }

  @Override
  public boolean fits(BlockPos cell) {
    var block = block(cell);
    return !work.refused().contains(cell)
        && work.open(block.getBlockData())
        && against(block).isPresent()
        && block.getWorld().getNearbyEntities(BoundingBox.of(block), PaperSite::solid).isEmpty();
  }

  private static boolean solid(Entity entity) {
    return entity instanceof LivingEntity
        && !(entity instanceof Player player && player.getGameMode() == GameMode.SPECTATOR);
  }

  private Optional<Block> against(Block block) {
    return FACES.stream()
        .map(block::getRelative)
        .filter(next -> work.holds(next.getBlockData()))
        .findFirst();
  }

  @Override
  public boolean put(BlockPos cell) {
    var block = block(cell);
    var body = body();
    var against = against(block).orElseThrow();
    var before = block.getState();
    block.setBlockData(BUILT.createBlockData(), false);
    var event =
        new BlockPlaceEvent(
            block, before, against, new ItemStack(BUILT), body, true, EquipmentSlot.HAND);
    if (!event.callEvent() || !event.canBuild()) {
      before.update(true, false);
      work.refused().add(cell);
      return false;
    }
    work.parts().bodies().swing(bot);
    work.parts().masonry().settle(block);
    return true;
  }

  @Override
  public int breakTicks(BlockPos cell) {
    return work.parts()
        .makeup()
        .at(cell)
        .map(data -> ticks(cell, data))
        .orElse(BlockWork.UNBREAKABLE);
  }

  @Override
  public boolean falls(BlockPos cell) {
    return work.parts()
        .makeup()
        .at(cell)
        .filter(data -> data.getMaterial().hasGravity())
        .isPresent();
  }

  @Override
  public boolean yields(BlockPos cell) {
    return !work.refused().contains(cell)
        && work.parts().makeup().at(cell).filter(work::open).isPresent();
  }
}
