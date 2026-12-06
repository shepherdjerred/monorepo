package com.shepherdjerred.thestorm.skills.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skills.domain.Skill;
import java.lang.reflect.Proxy;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.BlockFace;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.entity.ExperienceOrb;
import org.bukkit.entity.Wolf;
import org.bukkit.event.Event;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockCookEvent;
import org.bukkit.event.enchantment.EnchantItemEvent;
import org.bukkit.event.entity.EntityTameEvent;
import org.bukkit.event.inventory.BrewEvent;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.FurnaceExtractEvent;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemMendEvent;
import org.bukkit.inventory.BrewerInventory;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.InventoryView;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.MerchantInventory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Covers sealed-world gating, Salvage gold-block recovery, and Craft/Utility/Adventure XP. */
final class SkillListenerTest {

  @TempDir Path directory;

  private SkillsTestHarness harness;
  private CraftUtilityListener craft;
  private CombatListener combat;
  private AdventureArcaneListener adventure;

  @BeforeEach
  void start() {
    harness = new SkillsTestHarness(directory);
    craft = new CraftUtilityListener(harness.runtime, harness.abilities);
    combat = new CombatListener(harness.runtime, harness.abilities);
    adventure = new AdventureArcaneListener(harness.runtime, harness.abilities);
  }

  @AfterEach
  void stop() {
    harness.close();
  }

  @Test
  void mendingEarnsRepairExperienceInAnOrdinaryWorld() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");

    craft.onMend(mend(alice, world, 7));

    assertThat(harness.levels.awards).containsExactly("Alice:REPAIR:7");
  }

  @Test
  void aSealedWorldEarnsNoExperience() {
    harness.sealed.seal("arena");
    var arena = harness.server.addSimpleWorld("arena");
    var bob = harness.playerIn(arena, "Bob");

    craft.onMend(mend(bob, arena, 7));

    assertThat(harness.levels.awards).isEmpty();
    assertThat(harness.levelUps).isEmpty();
  }

  @Test
  void salvageOnGoldBlockRecoversIngredientsAndAwardsXp() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    harness.setLevel(alice, Skill.SALVAGE, 500);
    alice.getInventory().setItemInMainHand(new ItemStack(Material.IRON_PICKAXE));
    var goldBlock = world.getBlockAt(1, 5, 1);
    goldBlock.setType(Material.GOLD_BLOCK);

    var event =
        new PlayerInteractEvent(
            alice,
            Action.RIGHT_CLICK_BLOCK,
            alice.getInventory().getItemInMainHand(),
            goldBlock,
            BlockFace.UP,
            EquipmentSlot.HAND);
    craft.onBlockInteract(event);

    assertThat(event.useInteractedBlock()).isEqualTo(Event.Result.DENY);
    assertThat(alice.getInventory().contains(Material.IRON_PICKAXE)).isFalse();
    assertThat(alice.getInventory().contains(Material.IRON_INGOT)).isTrue();
    assertThat(harness.levels.awards).containsExactly("Alice:SALVAGE:20");
  }

  @Test
  void stormTierSalvageIsBlockedBelowLevel500() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    harness.stormItemGuard = _ -> true;
    harness.setLevel(alice, Skill.SALVAGE, 499);
    alice.getInventory().setItemInMainHand(new ItemStack(Material.DIAMOND_SWORD));
    var goldBlock = world.getBlockAt(1, 5, 1);
    goldBlock.setType(Material.GOLD_BLOCK);

    var event =
        new PlayerInteractEvent(
            alice,
            Action.RIGHT_CLICK_BLOCK,
            alice.getInventory().getItemInMainHand(),
            goldBlock,
            BlockFace.UP,
            EquipmentSlot.HAND);
    craft.onBlockInteract(event);

    assertThat(event.useInteractedBlock()).isEqualTo(Event.Result.DENY);
    assertThat(alice.getInventory().getItemInMainHand().getType())
        .isEqualTo(Material.DIAMOND_SWORD);
    assertThat(harness.levels.awards).isEmpty();
  }

  @Test
  void smeltingAndCookingAndCampfireAwardExpectedXp() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    var furnaceBlock = world.getBlockAt(2, 5, 2);
    furnaceBlock.setType(Material.FURNACE);

    craft.onFurnaceExtract(
        new FurnaceExtractEvent(alice, furnaceBlock, new ItemStack(Material.IRON_INGOT), 2, 1));
    craft.onFurnaceExtract(
        new FurnaceExtractEvent(alice, furnaceBlock, new ItemStack(Material.COOKED_BEEF), 1, 1));

    var campfire = world.getBlockAt(3, 5, 3);
    campfire.setType(Material.CAMPFIRE);
    craft.onBlockInteract(
        new PlayerInteractEvent(
            alice,
            Action.RIGHT_CLICK_BLOCK,
            new ItemStack(Material.BEEF),
            campfire,
            BlockFace.UP,
            EquipmentSlot.HAND));
    craft.onBlockCook(
        new BlockCookEvent(
            campfire, new ItemStack(Material.BEEF), new ItemStack(Material.COOKED_BEEF), null));

    assertThat(harness.levels.awards)
        .containsExactly("Alice:SMELTING:12", "Alice:COOKING:8", "Alice:COOKING:8");
  }

  @Test
  void alchemyBrewAwardsAlchemyXp() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    var standBlock = world.getBlockAt(4, 5, 4);
    standBlock.setType(Material.BREWING_STAND);
    var brewerInv =
        (BrewerInventory)
            Proxy.newProxyInstance(
                BrewerInventory.class.getClassLoader(),
                new Class<?>[] {BrewerInventory.class},
                (_, method, _) -> "getViewers".equals(method.getName()) ? List.of(alice) : null);

    craft.onBrew(new BrewEvent(standBlock, brewerInv, List.of(new ItemStack(Material.POTION)), 10));

    assertThat(harness.levels.awards).containsExactly("Alice:ALCHEMY:25");
  }

  @Test
  void enchantingTamingAndTradingAwardXp() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    var table = world.getBlockAt(5, 5, 5);
    table.setType(Material.ENCHANTING_TABLE);

    var enchantView =
        (InventoryView)
            Proxy.newProxyInstance(
                InventoryView.class.getClassLoader(),
                new Class<?>[] {InventoryView.class},
                (_, _, _) -> null);
    adventure.onEnchant(
        new EnchantItemEvent(
            alice,
            enchantView,
            table,
            new ItemStack(Material.IRON_SWORD),
            10,
            Map.of(Enchantment.SHARPNESS, 1),
            Enchantment.SHARPNESS,
            1,
            0));

    var wolf = world.spawn(alice.getLocation(), Wolf.class);
    combat.onTame(new EntityTameEvent(wolf, alice));

    var merchantInv =
        (MerchantInventory)
            Proxy.newProxyInstance(
                MerchantInventory.class.getClassLoader(),
                new Class<?>[] {MerchantInventory.class},
                (_, method, _) ->
                    switch (method.getName()) {
                      case "getType" -> InventoryType.MERCHANT;
                      case "getSize" -> 3;
                      case "getItem" -> new ItemStack(Material.EMERALD);
                      default -> null;
                    });
    var merchantView =
        (InventoryView)
            Proxy.newProxyInstance(
                InventoryView.class.getClassLoader(),
                new Class<?>[] {InventoryView.class},
                (_, method, _) ->
                    switch (method.getName()) {
                      case "getTopInventory" -> merchantInv;
                      case "getBottomInventory" -> alice.getInventory();
                      case "getPlayer" -> alice;
                      case "getType" -> InventoryType.MERCHANT;
                      case "convertSlot" -> 2;
                      case "getItem" -> new ItemStack(Material.EMERALD);
                      default -> null;
                    });
    adventure.onMerchantTrade(
        new InventoryClickEvent(
            merchantView,
            InventoryType.SlotType.RESULT,
            2,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL));

    assertThat(harness.levels.awards)
        .containsExactly("Alice:ARCANA:24", "Alice:TAMING:25", "Alice:TRADING:15");
  }

  private static PlayerItemMendEvent mend(PlayerMock player, World world, int amount) {
    var orb = world.spawn(player.getLocation(), ExperienceOrb.class);
    return new PlayerItemMendEvent(
        player, new ItemStack(Material.IRON_PICKAXE), EquipmentSlot.HAND, orb, amount, amount);
  }
}
