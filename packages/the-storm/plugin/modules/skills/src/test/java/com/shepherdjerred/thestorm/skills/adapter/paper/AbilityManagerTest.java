package com.shepherdjerred.thestorm.skills.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillLoadout;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Covers AbilityManager ready/activate flow, shared per-skill cooldown, and teardown. */
final class AbilityManagerTest {

  @TempDir Path directory;

  private SkillsTestHarness harness;

  @BeforeEach
  void start() {
    harness = new SkillsTestHarness(directory);
  }

  @AfterEach
  void stop() {
    harness.close();
  }

  @Test
  void rightClickArmsAndTriggersActiveAbilityWithSharedPerSkillCooldown() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    harness.setLevel(alice, Skill.MINING, 300);
    alice.getInventory().setItemInMainHand(new ItemStack(Material.DIAMOND_PICKAXE));

    harness.abilities.onInteract(
        new PlayerInteractEvent(
            alice,
            Action.RIGHT_CLICK_AIR,
            alice.getInventory().getItemInMainHand(),
            null,
            BlockFace.SELF,
            EquipmentSlot.HAND));

    assertThat(harness.abilities.isArmed(alice.getUniqueId(), Skill.MINING)).isTrue();

    var activated = harness.abilities.triggerIfArmed(alice, Skill.MINING);
    assertThat(activated).isPresent();
    assertThat(activated.orElseThrow().id()).isEqualTo("super_breaker");
    assertThat(harness.abilities.activeAbility(alice.getUniqueId(), Skill.MINING))
        .map(a -> a.id())
        .contains("super_breaker");

    // Swapping loadout to Vein Pulse still shares Mining's cooldown!
    harness.runtime.seedLoadout(
        alice.getUniqueId(), Skill.MINING, new SkillLoadout("vein_pulse", null, null));
    harness.clock.advanceSeconds(30);
    assertThat(harness.abilities.activeAbility(alice.getUniqueId(), Skill.MINING)).isEmpty();
    assertThat(harness.abilities.remainingCooldownSeconds(alice.getUniqueId(), Skill.MINING))
        .isPositive();
    assertThat(harness.abilities.activate(alice, Skill.MINING)).isEmpty();
  }

  @Test
  void sneakRightClickAndDisabledPreferencesAreRespected() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    harness.setLevel(alice, Skill.MINING, 100);
    alice.getInventory().setItemInMainHand(new ItemStack(Material.IRON_PICKAXE));

    harness.runtime.seedPreferences(
        alice.getUniqueId(),
        new SkillPreferences(
            SkillPreferences.DefaultView.GUI,
            true,
            true,
            true,
            SkillPreferences.AbilityTrigger.SNEAK_RIGHT_CLICK));

    alice.setSneaking(false);
    harness.abilities.onInteract(
        new PlayerInteractEvent(
            alice,
            Action.RIGHT_CLICK_AIR,
            alice.getInventory().getItemInMainHand(),
            null,
            BlockFace.SELF,
            EquipmentSlot.HAND));
    assertThat(harness.abilities.isArmed(alice.getUniqueId(), Skill.MINING)).isFalse();

    alice.setSneaking(true);
    harness.abilities.onInteract(
        new PlayerInteractEvent(
            alice,
            Action.RIGHT_CLICK_AIR,
            alice.getInventory().getItemInMainHand(),
            null,
            BlockFace.SELF,
            EquipmentSlot.HAND));
    assertThat(harness.abilities.isArmed(alice.getUniqueId(), Skill.MINING)).isTrue();

    harness.abilities.teardown(alice);
    harness.runtime.seedPreferences(
        alice.getUniqueId(),
        new SkillPreferences(
            SkillPreferences.DefaultView.GUI,
            true,
            true,
            true,
            SkillPreferences.AbilityTrigger.DISABLED));
    harness.abilities.onInteract(
        new PlayerInteractEvent(
            alice,
            Action.RIGHT_CLICK_AIR,
            alice.getInventory().getItemInMainHand(),
            null,
            BlockFace.SELF,
            EquipmentSlot.HAND));
    assertThat(harness.abilities.isArmed(alice.getUniqueId(), Skill.MINING)).isFalse();
  }

  @Test
  void worldChangeAndQuitTearDownActiveAbilities() {
    var world = harness.server.getWorld("world");
    var other = harness.server.addSimpleWorld("nether");
    var alice = harness.playerIn(world, "Alice");
    harness.setLevel(alice, Skill.WOODCUTTING, 100);

    assertThat(harness.abilities.activate(alice, Skill.WOODCUTTING)).isPresent();
    assertThat(harness.abilities.activeAbility(alice.getUniqueId(), Skill.WOODCUTTING)).isPresent();

    harness.abilities.onWorldChange(new PlayerChangedWorldEvent(alice, other));
    assertThat(harness.abilities.activeAbility(alice.getUniqueId(), Skill.WOODCUTTING)).isEmpty();

    harness.clock.advanceSeconds(200);
    assertThat(harness.abilities.activate(alice, Skill.WOODCUTTING)).isPresent();
    harness.runtime.onQuit(
        new PlayerQuitEvent(alice, (Component) null, PlayerQuitEvent.QuitReason.DISCONNECTED));
    assertThat(harness.abilities.activeAbility(alice.getUniqueId(), Skill.WOODCUTTING)).isEmpty();
  }

  @Test
  void offHandShieldNeverReadiesAndAnOffHandBlockOnlyClaimsBlockClicks() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    harness.setLevel(alice, Skill.MINING, 100);
    alice.getInventory().setItemInMainHand(new ItemStack(Material.DIAMOND_PICKAXE));
    var stone = world.getBlockAt(0, 3, 0);
    stone.setType(Material.STONE);

    alice.getInventory().setItemInOffHand(new ItemStack(Material.SHIELD));
    rightClick(alice, null);
    rightClick(alice, stone);
    assertThat(harness.abilities.isArmed(alice.getUniqueId(), Skill.MINING)).isFalse();

    alice.getInventory().setItemInOffHand(new ItemStack(Material.COBBLESTONE, 16));
    rightClick(alice, stone);
    assertThat(harness.abilities.isArmed(alice.getUniqueId(), Skill.MINING)).isFalse();
    rightClick(alice, null);
    assertThat(harness.abilities.isArmed(alice.getUniqueId(), Skill.MINING)).isTrue();
  }

  @Test
  void offHandFoodClaimsTheClickOnlyWhenThePlayerCanEat() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    harness.setLevel(alice, Skill.MINING, 100);
    alice.getInventory().setItemInMainHand(new ItemStack(Material.DIAMOND_PICKAXE));
    alice.getInventory().setItemInOffHand(new ItemStack(Material.BREAD, 8));

    alice.setFoodLevel(10);
    rightClick(alice, null);
    assertThat(harness.abilities.isArmed(alice.getUniqueId(), Skill.MINING)).isFalse();

    alice.setFoodLevel(20);
    rightClick(alice, null);
    assertThat(harness.abilities.isArmed(alice.getUniqueId(), Skill.MINING)).isTrue();
  }

  @Test
  void readyWindowLapsesWithoutAChatMessage() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    harness.setLevel(alice, Skill.MINING, 100);
    alice.getInventory().setItemInMainHand(new ItemStack(Material.DIAMOND_PICKAXE));

    rightClick(alice, null);
    assertThat(harness.abilities.isArmed(alice.getUniqueId(), Skill.MINING)).isTrue();
    var beforeExpiry = drainChat(alice);

    harness.clock.advanceSeconds(AbilityManager.ARMED_WINDOW_SECONDS + 1L);
    harness.server.getScheduler().performTicks(AbilityManager.ARMED_WINDOW_SECONDS * 20L + 1L);

    assertThat(harness.abilities.isArmed(alice.getUniqueId(), Skill.MINING)).isFalse();
    assertThat(beforeExpiry).noneMatch(line -> line.contains("lowered"));
    assertThat(drainChat(alice)).isEmpty();
  }

  @Test
  void cooldownShowsOnTheActionBarAtMostOnceEveryFiveSeconds() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    harness.setLevel(alice, Skill.MINING, 100);

    assertThat(harness.abilities.activate(alice, Skill.MINING)).isPresent();
    harness.clock.advanceSeconds(30);
    drainChat(alice);
    drainActionBar(alice);

    assertThat(harness.abilities.activate(alice, Skill.MINING)).isEmpty();
    assertThat(harness.abilities.arm(alice, Skill.MINING)).isFalse();
    assertThat(drainActionBar(alice))
        .singleElement()
        .satisfies(line -> assertThat(line).startsWith("Mining ability on cooldown ("));

    harness.clock.advanceSeconds(4);
    assertThat(harness.abilities.activate(alice, Skill.MINING)).isEmpty();
    assertThat(drainActionBar(alice)).isEmpty();

    harness.clock.advanceSeconds(1);
    assertThat(harness.abilities.activate(alice, Skill.MINING)).isEmpty();
    assertThat(drainActionBar(alice)).hasSize(1);
    assertThat(drainChat(alice)).noneMatch(line -> line.contains("cooldown"));
  }

  @Test
  void teardownRemovesTheHasteTheAbilityGrantedButKeepsOtherHaste() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    harness.setLevel(alice, Skill.MINING, 100);

    assertThat(harness.abilities.activate(alice, Skill.MINING)).isPresent();
    assertThat(alice.getPotionEffect(PotionEffectType.HASTE))
        .isNotNull()
        .satisfies(effect -> assertThat(effect.getAmplifier()).isEqualTo(1));
    harness.abilities.teardown(alice);
    assertThat(alice.getPotionEffect(PotionEffectType.HASTE)).isNull();

    harness.clock.advanceSeconds(200);
    assertThat(harness.abilities.activate(alice, Skill.MINING)).isPresent();
    alice.removePotionEffect(PotionEffectType.HASTE);
    alice.addPotionEffect(new PotionEffect(PotionEffectType.HASTE, 20 * 60 * 8, 1, false, true));
    harness.abilities.teardown(alice);
    assertThat(alice.getPotionEffect(PotionEffectType.HASTE)).isNotNull();
  }

  private void rightClick(PlayerMock player, @Nullable Block clicked) {
    harness.abilities.onInteract(
        new PlayerInteractEvent(
            player,
            clicked == null ? Action.RIGHT_CLICK_AIR : Action.RIGHT_CLICK_BLOCK,
            player.getInventory().getItemInMainHand(),
            clicked,
            clicked == null ? BlockFace.SELF : BlockFace.UP,
            EquipmentSlot.HAND));
  }

  private static List<String> drainChat(PlayerMock player) {
    var lines = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      lines.add(PlainTextComponentSerializer.plainText().serialize(message));
    }
    return lines;
  }

  private static List<String> drainActionBar(PlayerMock player) {
    var lines = new ArrayList<String>();
    for (var message = player.nextActionBar(); message != null; message = player.nextActionBar()) {
      lines.add(PlainTextComponentSerializer.plainText().serialize(message));
    }
    return lines;
  }
}
