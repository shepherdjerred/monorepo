package com.shepherdjerred.thestorm.skills.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skills.domain.ShippedSkills;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import java.lang.reflect.Proxy;
import org.bukkit.Material;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.Entity;
import org.bukkit.entity.SpectralArrow;
import org.bukkit.entity.ThrownPotion;
import org.bukkit.entity.Trident;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class SkillActivitiesTest {

  @BeforeAll
  static void startServer() {
    var server = MockBukkit.mock();
    server.addSimpleWorld("activities");
  }

  @AfterAll
  static void stopServer() {
    MockBukkit.unmock();
  }

  @Test
  void matureGatedAgeableCropsAreRecognized() {
    for (var crop :
        new Material[] {
          Material.WHEAT,
          Material.CARROTS,
          Material.POTATOES,
          Material.BEETROOTS,
          Material.NETHER_WART,
          Material.COCOA,
          Material.SWEET_BERRY_BUSH
        }) {
      assertThat(SkillActivities.isCrop(crop)).as(crop.name()).isTrue();
    }
    assertThat(SkillActivities.isCrop(Material.SUGAR_CANE)).isFalse();
    assertThat(SkillActivities.isCrop(Material.STONE)).isFalse();
  }

  @Test
  void farmablePlantsMapToHerbalismWithPositiveExperience() {
    var world = requireNonNull(MockBukkit.getOrCreateMock().getWorld("activities"));
    var block = world.getBlockAt(0, 5, 0);
    for (var plant :
        new Material[] {
          Material.SUGAR_CANE,
          Material.CACTUS,
          Material.BAMBOO,
          Material.MELON,
          Material.PUMPKIN,
          Material.KELP,
          Material.KELP_PLANT,
          Material.RED_MUSHROOM,
          Material.BROWN_MUSHROOM,
          Material.CAVE_VINES,
          Material.CAVE_VINES_PLANT,
          Material.VINE,
          Material.LILY_PAD,
          Material.TORCHFLOWER,
          Material.PITCHER_PLANT
        }) {
      assertThat(SkillActivities.isFarmablePlant(plant)).as(plant.name()).isTrue();
      block.setType(plant);
      assertThat(SkillActivities.block(block)).as(plant.name()).contains(Skill.HERBALISM);
      assertThat(SkillActivities.blockExperience(Skill.HERBALISM, plant, ShippedSkills.config()))
          .isPositive();
    }
    assertThat(SkillActivities.isFarmablePlant(Material.WHEAT)).isFalse();
    assertThat(SkillActivities.isFarmablePlant(Material.OAK_LOG)).isFalse();
    assertThat(SkillActivities.isFarmablePlant(Material.STONE)).isFalse();
  }

  @Test
  void berryHarvestableAndVerticalStalkHelpersClassifyCorrectly() {
    assertThat(SkillActivities.isHarvestableBerryBlock(Material.SWEET_BERRY_BUSH)).isTrue();
    assertThat(SkillActivities.isHarvestableBerryBlock(Material.CAVE_VINES)).isTrue();
    assertThat(SkillActivities.isHarvestableBerryBlock(Material.CAVE_VINES_PLANT)).isTrue();
    assertThat(SkillActivities.isHarvestableBerryBlock(Material.VINE)).isFalse();
    assertThat(SkillActivities.isHarvestableBerryBlock(Material.WHEAT)).isFalse();

    assertThat(SkillActivities.isVerticalStalk(Material.SUGAR_CANE)).isTrue();
    assertThat(SkillActivities.isVerticalStalk(Material.CACTUS)).isTrue();
    assertThat(SkillActivities.isVerticalStalk(Material.BAMBOO)).isTrue();
    assertThat(SkillActivities.isVerticalStalk(Material.KELP)).isFalse();
    assertThat(SkillActivities.isVerticalStalk(Material.KELP_PLANT)).isFalse();
    assertThat(SkillActivities.isVerticalStalk(Material.VINE)).isFalse();
  }

  @Test
  void saplingForLogIncludesPaleOakAndNetherStems() {
    assertThat(SkillActivities.saplingForLog(Material.PALE_OAK_LOG))
        .contains(Material.PALE_OAK_SAPLING);
    assertThat(SkillActivities.saplingForLog(Material.STRIPPED_PALE_OAK_LOG))
        .contains(Material.PALE_OAK_SAPLING);
    assertThat(SkillActivities.saplingForLog(Material.CRIMSON_STEM))
        .contains(Material.CRIMSON_FUNGUS);
    assertThat(SkillActivities.saplingForLog(Material.STRIPPED_CRIMSON_STEM))
        .contains(Material.CRIMSON_FUNGUS);
    assertThat(SkillActivities.saplingForLog(Material.WARPED_STEM))
        .contains(Material.WARPED_FUNGUS);
    assertThat(SkillActivities.saplingForLog(Material.STRIPPED_WARPED_STEM))
        .contains(Material.WARPED_FUNGUS);
    assertThat(SkillActivities.saplingForLog(Material.STONE)).isEmpty();
  }

  @Test
  void fertilizationTracksFlowersAndGrassButNotTreeStarters() {
    for (var starter :
        new Material[] {
          Material.OAK_SAPLING,
          Material.PALE_OAK_SAPLING,
          Material.MANGROVE_PROPAGULE,
          Material.AZALEA,
          Material.FLOWERING_AZALEA,
          Material.CRIMSON_FUNGUS,
          Material.WARPED_FUNGUS
        }) {
      assertThat(SkillActivities.isFertilizedTrackable(starter)).as(starter.name()).isFalse();
    }
    assertThat(SkillActivities.isFertilizedTrackable(Material.WHEAT)).isFalse();
    assertThat(SkillActivities.isFertilizedTrackable(Material.DANDELION)).isTrue();
    assertThat(SkillActivities.isFertilizedTrackable(Material.SHORT_GRASS)).isTrue();
    assertThat(SkillActivities.isFertilizedTrackable(Material.STONE)).isFalse();
  }

  @Test
  void grownTreesTrackEveryGatheringXpBlockType() {
    for (var material :
        new Material[] {
          Material.OAK_LOG,
          Material.WHEAT,
          Material.VINE,
          Material.DANDELION,
          Material.SHORT_GRASS,
          Material.ROOTED_DIRT,
          Material.DIAMOND_ORE
        }) {
      assertThat(SkillActivities.isGeneratedHarvestable(material)).as(material.name()).isTrue();
    }
    assertThat(SkillActivities.isGeneratedHarvestable(Material.OAK_LEAVES)).isFalse();
    assertThat(SkillActivities.isGeneratedHarvestable(Material.STONE)).isFalse();
  }

  @Test
  void maceUsesAxesWhileUnclassifiedMeleeHasNoSkill() {
    assertThat(SkillActivities.melee(Material.MACE)).contains(Skill.AXES);
    assertThat(SkillActivities.melee(Material.IRON_AXE)).contains(Skill.AXES);
    assertThat(SkillActivities.melee(Material.IRON_SWORD)).contains(Skill.SWORDS);
    assertThat(SkillActivities.melee(Material.IRON_PICKAXE)).isEmpty();
  }

  @Test
  void archeryExcludesThrownWeaponsAndPotions() {
    assertThat(SkillActivities.isArcheryProjectile(projectile(Arrow.class))).isTrue();
    assertThat(SkillActivities.isArcheryProjectile(projectile(SpectralArrow.class))).isTrue();
    assertThat(SkillActivities.isArcheryProjectile(projectile(Trident.class))).isFalse();
    assertThat(SkillActivities.isArcheryProjectile(projectile(ThrownPotion.class))).isFalse();
  }

  private static Entity projectile(Class<? extends Entity> type) {
    return (Entity)
        Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[] {type}, (_, _, _) -> null);
  }
}
