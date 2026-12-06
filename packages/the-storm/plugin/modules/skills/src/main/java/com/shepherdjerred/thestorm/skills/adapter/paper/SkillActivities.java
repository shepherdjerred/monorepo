package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillsConfig;
import java.util.Optional;
import org.bukkit.Material;
import org.bukkit.Tag;
import org.bukkit.block.Block;
import org.bukkit.block.data.Ageable;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.ElderGuardian;
import org.bukkit.entity.EnderDragon;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Ghast;
import org.bukkit.entity.Hoglin;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Monster;
import org.bukkit.entity.Phantom;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.Shulker;
import org.bukkit.entity.Slime;
import org.bukkit.entity.SpectralArrow;
import org.bukkit.entity.Trident;
import org.bukkit.entity.Warden;
import org.bukkit.entity.Wither;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.inventory.ItemStack;

/** Classifies server actions once, at the Paper boundary. */
final class SkillActivities {

  private SkillActivities() {}

  static Optional<Skill> block(Block block) {
    var material = block.getType();
    if (Tag.LOGS.isTagged(material)) {
      return Optional.of(Skill.WOODCUTTING);
    }
    if (isCrop(material) && block.getBlockData() instanceof Ageable age) {
      return age.getAge() == age.getMaximumAge() ? Optional.of(Skill.HERBALISM) : Optional.empty();
    }
    if (Tag.FLOWERS.isTagged(material) || material == Material.SHORT_GRASS) {
      return Optional.of(Skill.HERBALISM);
    }
    if (isExcavation(material)) {
      return Optional.of(Skill.EXCAVATION);
    }
    // Stone can be generated indefinitely by lava and water without a placement event.
    // Ore has a finite natural source and is safe to count for Mining.
    if (isOre(material)) {
      return Optional.of(Skill.MINING);
    }
    return Optional.empty();
  }

  static int blockExperience(Skill skill, Material material) {
    return blockExperience(skill, material, SkillsConfig.defaults());
  }

  static int blockExperience(Skill skill, Material material, SkillsConfig config) {
    var gathering = config.xpValues().gathering();
    return switch (skill) {
      case MINING -> oreExperience(material, gathering.mining());
      case WOODCUTTING -> gathering.woodcuttingLog();
      case EXCAVATION -> gathering.excavationBlock();
      case HERBALISM -> gathering.herbalismHarvest();
      default -> throw new IllegalArgumentException("not a gathering skill: " + skill);
    };
  }

  private static int oreExperience(Material material, SkillsConfig.MiningXpConfig mining) {
    if (!isOre(material)) {
      throw new IllegalArgumentException("not a mining ore: " + material);
    }
    if (material == Material.ANCIENT_DEBRIS) {
      return mining.ancientDebris();
    }
    if (isRareOre(material)) {
      return mining.rareOre();
    }
    return mining.commonOre();
  }

  private static boolean isRareOre(Material material) {
    return switch (material) {
      case DIAMOND_ORE,
          DEEPSLATE_DIAMOND_ORE,
          EMERALD_ORE,
          DEEPSLATE_EMERALD_ORE,
          GOLD_ORE,
          DEEPSLATE_GOLD_ORE,
          NETHER_GOLD_ORE ->
          true;
      default -> false;
    };
  }

  static int mobExperience(LivingEntity victim, SkillsConfig config) {
    var combat = config.xpValues().combat();
    if (isBossMob(victim)) {
      return combat.bossMob();
    }
    if (isHostileMob(victim)) {
      return combat.hostileMob();
    }
    return combat.passiveMob();
  }

  static boolean isBossMob(LivingEntity entity) {
    return entity instanceof Wither
        || entity instanceof EnderDragon
        || entity instanceof Warden
        || entity instanceof ElderGuardian;
  }

  static boolean isHostileMob(LivingEntity entity) {
    return entity instanceof Monster
        || entity instanceof Slime
        || entity instanceof Ghast
        || entity instanceof Phantom
        || entity instanceof Shulker
        || entity instanceof Hoglin;
  }

  static boolean isTridentAttack(EntityDamageByEntityEvent event, ItemStack weapon) {
    if (event.getDamager() instanceof Trident trident) {
      return trident.getShooter() instanceof org.bukkit.entity.Player;
    }
    return event.getDamager() instanceof org.bukkit.entity.Player
        && weapon.getType() == Material.TRIDENT;
  }

  static boolean isCookedFood(Material material) {
    return switch (material) {
      case COOKED_BEEF,
          COOKED_PORKCHOP,
          COOKED_MUTTON,
          COOKED_CHICKEN,
          COOKED_RABBIT,
          COOKED_COD,
          COOKED_SALMON,
          BAKED_POTATO,
          DRIED_KELP,
          BREAD,
          PUMPKIN_PIE,
          RABBIT_STEW,
          MUSHROOM_STEW,
          BEETROOT_SOUP,
          COOKIE,
          CAKE ->
          true;
      default -> false;
    };
  }

  static boolean isRawProduce(Material material) {
    return switch (material) {
      case APPLE,
          CARROT,
          POTATO,
          BEETROOT,
          MELON_SLICE,
          SWEET_BERRIES,
          GLOW_BERRIES,
          CHORUS_FRUIT ->
          true;
      default -> false;
    };
  }

  static Optional<Material> autoSmeltOutput(Material raw) {
    return switch (raw) {
      case RAW_IRON -> Optional.of(Material.IRON_INGOT);
      case RAW_GOLD -> Optional.of(Material.GOLD_INGOT);
      case RAW_COPPER -> Optional.of(Material.COPPER_INGOT);
      default -> Optional.empty();
    };
  }

  static Optional<Material> saplingForLog(Material log) {
    return switch (log) {
      case OAK_LOG, STRIPPED_OAK_LOG -> Optional.of(Material.OAK_SAPLING);
      case SPRUCE_LOG, STRIPPED_SPRUCE_LOG -> Optional.of(Material.SPRUCE_SAPLING);
      case BIRCH_LOG, STRIPPED_BIRCH_LOG -> Optional.of(Material.BIRCH_SAPLING);
      case JUNGLE_LOG, STRIPPED_JUNGLE_LOG -> Optional.of(Material.JUNGLE_SAPLING);
      case ACACIA_LOG, STRIPPED_ACACIA_LOG -> Optional.of(Material.ACACIA_SAPLING);
      case DARK_OAK_LOG, STRIPPED_DARK_OAK_LOG -> Optional.of(Material.DARK_OAK_SAPLING);
      case CHERRY_LOG, STRIPPED_CHERRY_LOG -> Optional.of(Material.CHERRY_SAPLING);
      case MANGROVE_LOG, STRIPPED_MANGROVE_LOG -> Optional.of(Material.MANGROVE_PROPAGULE);
      default -> Optional.empty();
    };
  }

  static Optional<Skill> combat(EntityDamageByEntityEvent event, ItemStack weapon) {
    Entity attacker = event.getDamager();
    if (isArcheryProjectile(attacker) && attacker instanceof Projectile projectile) {
      return projectile.getShooter() instanceof org.bukkit.entity.Player
          ? Optional.of(Skill.ARCHERY)
          : Optional.empty();
    }
    if (!(attacker instanceof org.bukkit.entity.Player)) {
      return Optional.empty();
    }
    return melee(weapon.getType());
  }

  static boolean isArcheryProjectile(Entity entity) {
    return entity instanceof Arrow || entity instanceof SpectralArrow;
  }

  static Optional<Skill> melee(Material material) {
    String name = material.name();
    if (name.endsWith("_SWORD")) {
      return Optional.of(Skill.SWORDS);
    }
    if (name.endsWith("_AXE") || material == Material.MACE) {
      return Optional.of(Skill.AXES);
    }
    return material.isAir() ? Optional.of(Skill.UNARMED) : Optional.empty();
  }

  static boolean isCrop(Material material) {
    return switch (material) {
      case WHEAT, CARROTS, POTATOES, BEETROOTS, NETHER_WART, COCOA, SWEET_BERRY_BUSH -> true;
      default -> false;
    };
  }

  static boolean isFertilizedPlant(Material material) {
    return Tag.FLOWERS.isTagged(material) || material == Material.SHORT_GRASS;
  }

  static boolean isFertilizedTrackable(Material material) {
    return isFertilizedPlant(material) || isTreeStarter(material);
  }

  /** Blocks a grown tree can create that may later earn gathering XP. */
  static boolean isGeneratedHarvestable(Material material) {
    return Tag.LOGS.isTagged(material)
        || isCrop(material)
        || isFertilizedPlant(material)
        || isExcavation(material)
        || isOre(material);
  }

  static boolean isTreeStarter(Material material) {
    return Tag.SAPLINGS.isTagged(material)
        || material == Material.MANGROVE_PROPAGULE
        || material == Material.AZALEA
        || material == Material.FLOWERING_AZALEA
        || material == Material.CRIMSON_FUNGUS
        || material == Material.WARPED_FUNGUS;
  }

  private static boolean isExcavation(Material material) {
    return switch (material) {
      case DIRT, GRASS_BLOCK, COARSE_DIRT, PODZOL, ROOTED_DIRT, SAND, RED_SAND, GRAVEL, CLAY, MUD ->
          true;
      default -> false;
    };
  }

  static boolean isOre(Material material) {
    return material.name().endsWith("_ORE") || material == Material.ANCIENT_DEBRIS;
  }
}
