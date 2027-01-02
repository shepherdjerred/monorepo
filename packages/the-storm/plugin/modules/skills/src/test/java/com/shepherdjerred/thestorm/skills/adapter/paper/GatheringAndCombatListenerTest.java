package com.shepherdjerred.thestorm.skills.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillLoadout;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.TreeType;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.Ageable;
import org.bukkit.entity.Item;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockFertilizeEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.player.PlayerFishEvent;
import org.bukkit.event.player.PlayerHarvestBlockEvent;
import org.bukkit.event.world.StructureGrowEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockbukkit.mockbukkit.block.BlockMock;
import org.mockbukkit.mockbukkit.entity.FishHookMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Covers PvE-only combat isolation, block provenance, and Herbalism/Woodcutting gathering. */
final class GatheringAndCombatListenerTest {

  @TempDir Path directory;

  private SkillsTestHarness.FixedRandom random;
  private SkillsTestHarness harness;
  private BlockProvenanceListener provenance;
  private GatheringListener gathering;
  private CombatListener combat;

  @BeforeEach
  void start() {
    random = new SkillsTestHarness.FixedRandom(0.0);
    harness = new SkillsTestHarness(directory, random);
    provenance = new BlockProvenanceListener(harness.runtime);
    gathering = new GatheringListener(harness.runtime, harness.abilities);
    combat = new CombatListener(harness.runtime, harness.abilities);
  }

  @AfterEach
  void stop() {
    harness.close();
  }

  @Test
  void pvpCombatReceivesNoSkillBonusDamageOrXp() {
    var world = harness.world;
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
    var world = harness.world;
    var alice = harness.playerIn(world, "Alice");
    harness.setLevel(alice, Skill.MINING, 500);
    harness.setLevel(alice, Skill.WOODCUTTING, 500);
    harness.runtime.seedLoadout(
        alice.getUniqueId(), Skill.MINING, new SkillLoadout("vein_pulse", null, null));
    harness.runtime.seedLoadout(
        alice.getUniqueId(), Skill.WOODCUTTING, new SkillLoadout("tree_feller", null, null));

    var oreOrigin = withDrop(world.getBlockAt(10, 5, 10), Material.IRON_ORE, Material.RAW_IRON);
    var oreProtected = withDrop(world.getBlockAt(11, 5, 10), Material.IRON_ORE, Material.RAW_IRON);

    var logOrigin = withDrop(world.getBlockAt(20, 5, 20), Material.OAK_LOG, Material.OAK_LOG);
    var logProtected = withDrop(world.getBlockAt(20, 6, 20), Material.OAK_LOG, Material.OAK_LOG);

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

  @ParameterizedTest
  @CsvSource({
    "COD, false, 2",
    "COD, true, 2",
    "SADDLE, false, 2",
    "ENCHANTED_BOOK, true, 1",
    "POPPED_CHORUS_FRUIT, true, 1",
  })
  void theExtraCatchNeverCopiesAnItemThePluginMade(Material material, boolean made, int drops) {
    var angler = harness.playerIn(harness.world, "Alice");
    harness.setLevel(angler, Skill.FISHING, 1000);
    var stack = ItemStack.of(material);
    if (made) {
      stack.editPersistentDataContainer(data ->
          data.set(new NamespacedKey("thestorm", "kind"), PersistentDataType.STRING, "made"));
    }
    var caught = harness.world.dropItem(angler.getLocation(), stack);
    var hook = new FishHookMock(harness.server, UUID.randomUUID());

    gathering.onFish(
        new PlayerFishEvent(
            angler, caught, hook, EquipmentSlot.HAND, PlayerFishEvent.State.CAUGHT_FISH));

    assertThat(harness.world.getEntitiesByClass(Item.class))
        .filteredOn(item -> item.getItemStack().equals(stack))
        .hasSize(drops);
  }

  @Test
  void plantedMatureCropGrantsXpGreenThumbAndGreenTerraEvenWithStaleMarker() {
    var alice = harness.playerIn(harness.world, "Alice");
    harness.setLevel(alice, Skill.HERBALISM, 200);
    harness.runtime.seedLoadout(
        alice.getUniqueId(),
        Skill.HERBALISM,
        new SkillLoadout("green_terra", "herbalism_spec1_agronomist", null));
    // Above passive extra-drop chance (0.05), below Green Terra (0.55) and Green Thumb (0.36).
    random.set(0.30);

    var wheat = harness.world.getBlockAt(6, 5, 6);
    wheat.setType(Material.WHEAT);
    placeBlock(alice, wheat, Material.WHEAT_SEEDS);
    assertThat(harness.levels.placed).doesNotContain(SkillRuntime.position(wheat));

    // Simulate a stale pre-deploy marker in skills_placed_block for an existing player farm.
    var wheatPos = SkillRuntime.position(wheat);
    harness.levels.placed.add(wheatPos);
    var mature = (Ageable) wheat.getBlockData();
    mature.setAge(mature.getMaximumAge());
    wheat.setBlockData(mature);
    wheat.setDrops(List.of(new ItemStack(Material.WHEAT)));

    assertThat(harness.abilities.arm(alice, Skill.HERBALISM)).isTrue();
    gathering.onBreak(new BlockBreakEvent(wheat, alice));
    wheat.setType(Material.AIR);
    harness.server.getScheduler().performTicks(3);

    assertThat(harness.levels.awards).containsExactly("Alice:HERBALISM:8");
    assertThat(harness.levels.placed).doesNotContain(wheatPos);
    assertThat(harness.abilities.activeAbility(alice.getUniqueId(), Skill.HERBALISM)).isPresent();
    assertThat(droppedMaterials()).contains(Material.WHEAT);
    assertThat(wheat.getType()).isEqualTo(Material.WHEAT);
    assertThat(((Ageable) wheat.getBlockData()).getAge()).isEqualTo(1);
  }

  @Test
  void immatureCropGrantsNoXpAndCleansStaleMarker() {
    var alice = harness.playerIn(harness.world, "Alice");
    var wheat = harness.world.getBlockAt(7, 5, 7);
    wheat.setType(Material.WHEAT);
    wheat.setDrops(List.of(new ItemStack(Material.WHEAT_SEEDS)));
    var wheatPos = SkillRuntime.position(wheat);
    harness.levels.placed.add(wheatPos);

    gathering.onBreak(new BlockBreakEvent(wheat, alice));
    harness.server.getScheduler().performTicks(2);

    assertThat(harness.levels.awards).isEmpty();
    assertThat(harness.levels.placed).doesNotContain(wheatPos);
  }

  @Test
  void plantedSaplingGrownIntoTreeGrantsWoodcuttingXpAndTreeFellerWhilePlacedLogIsBlocked() {
    var alice = harness.playerIn(harness.world, "Alice");
    harness.setLevel(alice, Skill.WOODCUTTING, 500);
    harness.runtime.seedLoadout(
        alice.getUniqueId(), Skill.WOODCUTTING, new SkillLoadout("tree_feller", null, null));

    var sapling = harness.world.getBlockAt(12, 5, 12);
    sapling.setType(Material.OAK_SAPLING);
    placeBlock(alice, sapling, Material.OAK_SAPLING);
    assertThat(harness.levels.placed).doesNotContain(SkillRuntime.position(sapling));

    // Bonemealing a sapling does not mark it placed, while a bonemealed flower still is.
    var flower = harness.world.getBlockAt(15, 5, 15);
    var flowerState = flower.getState();
    flowerState.setType(Material.DANDELION);
    provenance.onFertilize(
        new BlockFertilizeEvent(sapling, alice, List.of(sapling.getState(), flowerState)));
    assertThat(harness.levels.placed).doesNotContain(SkillRuntime.position(sapling));
    assertThat(harness.levels.placed).contains(SkillRuntime.position(flower));

    // Tree growth clears any stale markers at the trunk and generated log positions.
    var upperTrunk = harness.world.getBlockAt(12, 6, 12);
    harness.levels.placed.add(SkillRuntime.position(sapling));
    harness.levels.placed.add(SkillRuntime.position(upperTrunk));
    var bottomLogState = sapling.getState();
    bottomLogState.setType(Material.OAK_LOG);
    var topLogState = upperTrunk.getState();
    topLogState.setType(Material.OAK_LOG);
    provenance.onTreeGrow(
        new StructureGrowEvent(
            sapling.getLocation(),
            TreeType.TREE,
            true,
            alice,
            List.of(bottomLogState, topLogState)));
    assertThat(harness.levels.placed)
        .doesNotContain(SkillRuntime.position(sapling), SkillRuntime.position(upperTrunk));

    // Materialize the grown trunk and place an adjacent player-placed log that must be skipped.
    var trunkBase = withDrop(sapling, Material.OAK_LOG, Material.OAK_LOG);
    var trunkUpper = withDrop(upperTrunk, Material.OAK_LOG, Material.OAK_LOG);
    var adjacentPlacedLog =
        withDrop(harness.world.getBlockAt(13, 5, 12), Material.OAK_LOG, Material.OAK_LOG);
    placeBlock(alice, adjacentPlacedLog, Material.OAK_LOG);
    var standalonePlacedLog =
        withDrop(harness.world.getBlockAt(30, 5, 30), Material.OAK_LOG, Material.OAK_LOG);
    placeBlock(alice, standalonePlacedLog, Material.OAK_LOG);

    assertThat(harness.abilities.activate(alice, Skill.WOODCUTTING)).isPresent();
    alice.getInventory().setItemInMainHand(new ItemStack(Material.DIAMOND_AXE));
    gathering.onBreak(new BlockBreakEvent(trunkBase, alice));
    harness.server.getScheduler().performTicks(3);

    assertThat(harness.levels.awards)
        .containsExactly("Alice:WOODCUTTING:12", "Alice:WOODCUTTING:12");
    assertThat(trunkUpper.getType()).isEqualTo(Material.AIR);
    assertThat(adjacentPlacedLog.getType()).isEqualTo(Material.OAK_LOG);

    harness.levels.awards.clear();
    gathering.onBreak(new BlockBreakEvent(standalonePlacedLog, alice));
    harness.server.getScheduler().performTicks(2);
    assertThat(harness.levels.awards).isEmpty();
  }

  @Test
  void berryBushAndCaveVinesHarvestGrantHerbalismXpAndExtraDrops() {
    var alice = harness.playerIn(harness.world, "Alice");
    harness.setLevel(alice, Skill.HERBALISM, 200);
    harness.runtime.seedLoadout(
        alice.getUniqueId(), Skill.HERBALISM, new SkillLoadout("green_terra", null, null));
    random.set(0.0);

    var bush = harness.world.getBlockAt(8, 5, 8);
    bush.setType(Material.SWEET_BERRY_BUSH);
    assertThat(harness.abilities.arm(alice, Skill.HERBALISM)).isTrue();
    gathering.onHarvest(
        new PlayerHarvestBlockEvent(
            alice, bush, EquipmentSlot.HAND, List.of(new ItemStack(Material.SWEET_BERRIES, 2))));

    var vine = harness.world.getBlockAt(9, 7, 9);
    vine.setType(Material.CAVE_VINES);
    gathering.onHarvest(
        new PlayerHarvestBlockEvent(
            alice, vine, EquipmentSlot.HAND, List.of(new ItemStack(Material.GLOW_BERRIES, 1))));

    assertThat(harness.levels.awards).containsExactly("Alice:HERBALISM:8", "Alice:HERBALISM:8");
    assertThat(harness.abilities.activeAbility(alice.getUniqueId(), Skill.HERBALISM)).isPresent();
    assertThat(droppedMaterials()).contains(Material.SWEET_BERRIES, Material.GLOW_BERRIES);
  }

  @Test
  void verticalStalkSkipsPlacedBaseAndAwardsNaturalUpperSegments() {
    var alice = harness.playerIn(harness.world, "Alice");
    harness.setLevel(alice, Skill.HERBALISM, 200);
    random.set(0.0);

    var base =
        withDrop(harness.world.getBlockAt(40, 5, 40), Material.SUGAR_CANE, Material.SUGAR_CANE);
    var middle =
        withDrop(harness.world.getBlockAt(40, 6, 40), Material.SUGAR_CANE, Material.SUGAR_CANE);
    var top =
        withDrop(harness.world.getBlockAt(40, 7, 40), Material.SUGAR_CANE, Material.SUGAR_CANE);
    placeBlock(alice, base, Material.SUGAR_CANE);
    assertThat(harness.levels.placed).containsExactly(SkillRuntime.position(base));

    gathering.onBreak(new BlockBreakEvent(base, alice));
    harness.server.getScheduler().performTicks(3);

    assertThat(harness.levels.awards).containsExactly("Alice:HERBALISM:8", "Alice:HERBALISM:8");
    assertThat(harness.levels.placed).isEmpty();
    assertThat(droppedMaterials()).containsExactly(Material.SUGAR_CANE, Material.SUGAR_CANE);
    assertThat(middle.getType()).isEqualTo(Material.SUGAR_CANE);
    assertThat(top.getType()).isEqualTo(Material.SUGAR_CANE);

    // Directly placing every stalk segment earns no XP and cleans up all markers.
    harness.levels.awards.clear();
    placeBlock(alice, base, Material.SUGAR_CANE);
    placeBlock(alice, middle, Material.SUGAR_CANE);
    placeBlock(alice, top, Material.SUGAR_CANE);
    gathering.onBreak(new BlockBreakEvent(base, alice));
    harness.server.getScheduler().performTicks(3);

    assertThat(harness.levels.awards).isEmpty();
    assertThat(harness.levels.placed).isEmpty();
  }

  private static BlockMock withDrop(BlockMock block, Material blockType, Material dropType) {
    block.setType(blockType);
    block.setDrops(List.of(new ItemStack(dropType)));
    return block;
  }

  private void placeBlock(PlayerMock player, Block block, Material itemType) {
    var against = block.getRelative(BlockFace.DOWN);
    provenance.onPlace(
        new BlockPlaceEvent(
            block,
            block.getState(),
            against,
            new ItemStack(itemType),
            player,
            true,
            EquipmentSlot.HAND));
  }

  private List<Material> droppedMaterials() {
    return harness.world.getEntitiesByClass(Item.class).stream()
        .map(item -> item.getItemStack().getType())
        .toList();
  }
}
