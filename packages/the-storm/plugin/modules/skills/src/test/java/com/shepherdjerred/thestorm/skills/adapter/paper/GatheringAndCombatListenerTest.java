package com.shepherdjerred.thestorm.skills.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillLoadout;
import java.nio.file.Path;
import org.bukkit.Material;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Covers PvE-only combat isolation and BlockBreakGuard refusal on Vein Pulse and Tree Feller. */
final class GatheringAndCombatListenerTest {

  @TempDir Path directory;

  private SkillsTestHarness harness;
  private GatheringListener gathering;
  private CombatListener combat;

  @BeforeEach
  void start() {
    harness = new SkillsTestHarness(directory);
    gathering = new GatheringListener(harness.runtime, harness.abilities);
    combat = new CombatListener(harness.runtime, harness.abilities);
  }

  @AfterEach
  void stop() {
    harness.close();
  }

  @Test
  void pvpCombatReceivesNoSkillBonusDamageOrXp() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    var bob = harness.playerIn(world, "Bob");
    harness.setLevel(alice, Skill.SWORDS, 1000);
    alice.getInventory().setItemInMainHand(new ItemStack(Material.DIAMOND_SWORD));
    harness.server.getPluginManager().registerEvents(combat, harness.context.plugin());

    double healthBefore = bob.getHealth();
    bob.damage(6.0, alice);

    assertThat(bob.getHealth()).isEqualTo(healthBefore - 6.0);
    assertThat(harness.levels.awards).isEmpty();
  }

  @Test
  void blockBreakGuardRefusesProtectedBlocksDuringVeinPulseAndTreeFeller() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    harness.setLevel(alice, Skill.MINING, 500);
    harness.setLevel(alice, Skill.WOODCUTTING, 500);
    harness.runtime.seedLoadout(
        alice.getUniqueId(), Skill.MINING, new SkillLoadout("vein_pulse", null, null));
    harness.runtime.seedLoadout(
        alice.getUniqueId(), Skill.WOODCUTTING, new SkillLoadout("tree_feller", null, null));

    // Origin iron ore at (10, 5, 10); adjacent iron ore at (11, 5, 10) is protected!
    var oreOrigin = world.getBlockAt(10, 5, 10);
    var oreProtected = world.getBlockAt(11, 5, 10);
    oreOrigin.setType(Material.IRON_ORE);
    oreProtected.setType(Material.IRON_ORE);

    // Origin oak log at (20, 5, 20); adjacent oak log at (20, 6, 20) is protected!
    var logOrigin = world.getBlockAt(20, 5, 20);
    var logProtected = world.getBlockAt(20, 6, 20);
    logOrigin.setType(Material.OAK_LOG);
    logProtected.setType(Material.OAK_LOG);

    harness.blockBreakGuard =
        (_, block) -> !block.equals(oreProtected) && !block.equals(logProtected);

    assertThat(harness.abilities.activate(alice, Skill.MINING)).isPresent();
    alice.getInventory().setItemInMainHand(new ItemStack(Material.DIAMOND_PICKAXE));
    gathering.onBreak(new BlockBreakEvent(oreOrigin, alice));

    assertThat(harness.abilities.activate(alice, Skill.WOODCUTTING)).isPresent();
    alice.getInventory().setItemInMainHand(new ItemStack(Material.DIAMOND_AXE));
    gathering.onBreak(new BlockBreakEvent(logOrigin, alice));

    harness.server.getScheduler().performTicks(2);

    assertThat(oreProtected.getType()).isEqualTo(Material.IRON_ORE);
    assertThat(logProtected.getType()).isEqualTo(Material.OAK_LOG);
  }
}
