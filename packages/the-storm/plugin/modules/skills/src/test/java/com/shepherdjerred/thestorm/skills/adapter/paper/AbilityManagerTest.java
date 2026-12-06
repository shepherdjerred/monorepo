package com.shepherdjerred.thestorm.skills.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillLoadout;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import java.nio.file.Path;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.block.BlockFace;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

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
}
