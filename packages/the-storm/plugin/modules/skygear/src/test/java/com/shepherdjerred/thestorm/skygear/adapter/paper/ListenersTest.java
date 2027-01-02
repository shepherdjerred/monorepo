package com.shepherdjerred.thestorm.skygear.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.BlockChanges;
import com.shepherdjerred.thestorm.core.world.PlacedBlocks;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import java.util.List;
import java.util.OptionalInt;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Item;
import org.bukkit.entity.LivingEntity;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.player.PlayerItemDamageEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.Damageable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

/** Skyglass from generated glass only, and elytra wear in Skylands only. */
final class ListenersTest {

  private final Harness harness = new Harness();
  private final PlayerMock player = harness.player("Miner");
  private final SkyglassListener glass =
      new SkyglassListener(
          harness.runtime,
          harness.items,
          new PlacedBlocks(new NamespacedKey("thestorm", "placed_skyglass")),
          new SkyglassListener.Odds(new Unlevelled(), harness.random));
  private final FlightLimiter flight = new FlightLimiter(harness.runtime);

  ListenersTest() {
    harness.changes.watch(glass::onMechanism);
    player.getInventory().setItemInMainHand(ItemStack.of(Material.IRON_PICKAXE));
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private static Block glass(WorldMock world, int x) {
    var block = world.getBlockAt(x, 60, 0);
    block.setType(Material.LIGHT_BLUE_STAINED_GLASS);
    return block;
  }

  private int skyglassFrom(Block block) {
    glass.onBreak(new BlockBreakEvent(block, player));
    var total = 0;
    for (var item : block.getWorld().getEntitiesByClass(Item.class)) {
      if (harness.items.is(item.getItemStack(), GearKind.SKYGLASS)) {
        total += item.getItemStack().getAmount();
      }
      item.remove();
    }
    return total;
  }

  @Test
  void generatedGlassGivesSkyglassInSkylandsOnly() {
    assertThat(skyglassFrom(glass(harness.skylands, 0))).isBetween(1, 3);
    assertThat(skyglassFrom(glass(harness.world, 0))).isZero();
  }

  @Test
  void glassAPlayerPlacedGivesNothing() {
    var block = glass(harness.skylands, 0);
    glass.onPlace(
        new BlockPlaceEvent(
            block,
            block.getState(),
            block.getRelative(BlockFace.DOWN),
            ItemStack.of(block.getType()),
            player,
            true,
            EquipmentSlot.HAND));

    assertThat(skyglassFrom(block)).isZero();
  }

  @Test
  void glassAPistonMovedGivesNothing() {
    var block = glass(harness.skylands, 1);
    glass.onPistonExtend(
        new BlockPistonExtendEvent(
            harness.skylands.getBlockAt(0, 60, 0), List.of(block), BlockFace.EAST));

    assertThat(skyglassFrom(glass(harness.skylands, 2))).isZero();
  }

  @Test
  void glassASignBridgePutBackGivesNothing() {
    var block = harness.skylands.getBlockAt(4, 60, 0);
    block.setType(Material.AIR);
    harness
        .changes
        .prepare(
            "#mechanics",
            List.of(
                new BlockChanges.Update(
                    block, Material.LIGHT_BLUE_STAINED_GLASS.createBlockData(), false)))
        .apply();

    assertThat(skyglassFrom(block)).isZero();
  }

  @Test
  void silkTouchTakesTheBlockInstead() {
    var pick = ItemStack.of(Material.IRON_PICKAXE);
    pick.addEnchantment(Enchantment.SILK_TOUCH, 1);
    player.getInventory().setItemInMainHand(pick);

    assertThat(skyglassFrom(glass(harness.skylands, 0))).isZero();
  }

  private int wear(WorldMock world, int alreadyWorn) {
    player.teleport(new Location(world, 0, 100, 0));
    var elytra = ItemStack.of(Material.ELYTRA);
    elytra.editMeta(Damageable.class, meta -> meta.setDamage(alreadyWorn));
    var event = new PlayerItemDamageEvent(player, elytra, 1, 1);
    flight.onWear(event);
    return event.getDamage();
  }

  @Test
  void elytraWearEightTimesAsFastInSkylandsOnly() {
    assertThat(wear(harness.skylands, 0)).isEqualTo(8);
    assertThat(wear(harness.world, 0)).isEqualTo(1);
  }

  @Test
  void elytraAreNeverDestroyed() {
    var most = Material.ELYTRA.getMaxDurability();

    assertThat(wear(harness.skylands, most - 3)).isEqualTo(2);
  }

  @Test
  void otherArmourWearsAsUsual() {
    player.teleport(new Location(harness.skylands, 0, 100, 0));
    var event = new PlayerItemDamageEvent(player, ItemStack.of(Material.DIAMOND_CHESTPLATE), 1, 1);
    flight.onWear(event);

    assertThat(event.getDamage()).isEqualTo(1);
  }

  private static final class Unlevelled implements MobLevels {
    @Override
    public OptionalInt levelOf(Entity entity) {
      return OptionalInt.empty();
    }

    @Override
    public void strip(LivingEntity mob) {}
  }
}
