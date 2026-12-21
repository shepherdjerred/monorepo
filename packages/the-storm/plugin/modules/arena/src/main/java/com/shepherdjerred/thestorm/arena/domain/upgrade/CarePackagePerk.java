package com.shepherdjerred.thestorm.arena.domain.upgrade;

import java.util.List;
import java.util.Optional;

/**
 * Original Minecraft-native care package perks across Iron, Diamond and Netherite tiers. Every perk
 * is run-scoped and cleared cleanly on leave, death or arena reset.
 */
public enum CarePackagePerk {
  // Iron tier (mid-act drops: waves 5, 15, 25, 35, 45, 55, 65)
  MACE_DROP_MOMENTUM(
      CarePackageTier.IRON,
      "Mace-Drop Momentum",
      "MACE",
      false,
      "Falling 2+ blocks onto mobs slams the floor for height-scaled AoE damage; immune to arena fall damage."),
  CINDER_STRIDE(
      CarePackageTier.IRON,
      "Cinder Stride",
      "MAGMA_CREAM",
      false,
      "Sprinting leaves ember and frost particles behind you that ignite and slow chasing mobs."),
  LODESTONE_PULL(
      CarePackageTier.IRON,
      "Lodestone Pull",
      "LODESTONE",
      false,
      "Every 5th hit magnetizes nearby wave mobs into one tight clump with Slowness II."),
  SPIRIT_HOUND_CALL(
      CarePackageTier.IRON,
      "Spirit Hound Call",
      "BONE",
      false,
      "Slain wave mobs have a 30% chance to rise as glowing allied Arena Wolves for 15s."),
  SPLIT_SHAFT_VOLLEY(
      CarePackageTier.IRON,
      "Split-Shaft Volley",
      "SPECTRAL_ARROW",
      false,
      "Fully charged bow shots split on impact, firing 2 splinter arrows into nearby wave mobs."),
  GLADIATORS_SATCHEL(
      CarePackageTier.IRON,
      "Gladiator's Satchel",
      "GOLDEN_APPLE",
      true,
      "Immediate: full heal, 4 Absorption hearts (30s), 2 Golden Apples and 1 Arena Totem of Undying."),

  // Diamond tier (boss drops: waves 10, 20, 40, 60)
  CONDUCTIVE_CHAIN(
      CarePackageTier.DIAMOND,
      "Conductive Chain",
      "COPPER_BLOCK",
      false,
      "Attacks tag mobs with copper static; 35% of your damage arcs to up to 3 nearby wave mobs."),
  ENDER_SLIP(
      CarePackageTier.DIAMOND,
      "Ender Slip",
      "ENDER_PEARL",
      false,
      "Dropping below 40% HP blinks you 6 blocks away with 3s Invisibility + Speed II and blasts mobs (25s CD)."),
  WITHERS_HUNGER(
      CarePackageTier.DIAMOND,
      "Wither's Hunger",
      "WITHER_ROSE",
      false,
      "Attacks leech 1 HP on hit; the lower your health, the faster and harder you swing (up to +45%)."),
  AFTERIMAGE_BLADE(
      CarePackageTier.DIAMOND,
      "Afterimage Blade",
      "ECHO_SHARD",
      false,
      "Every 3rd melee hit triggers a delayed Sculk-echo second strike and wide sweeping cleave."),
  SHIELDBREAKER_COUNTER(
      CarePackageTier.DIAMOND,
      "Shieldbreaker Counter",
      "SHIELD",
      false,
      "Blocking or taking heavy melee damage blasts attackers back with 150% reflected damage (6s CD)."),
  OMINOUS_WAGER(
      CarePackageTier.DIAMOND,
      "Ominous Wager",
      "OMINOUS_TRIAL_KEY",
      false,
      "Deal +30% damage and take +15% damage; every 10 kills bursts a golden heal and Speed boost."),

  // Netherite tier (major boss milestones: waves 30, 50, 70)
  COLOSSUS_FRAME(
      CarePackageTier.NETHERITE,
      "Colossus Frame",
      "NETHERITE_CHESTPLATE",
      false,
      "Grow to 1.35x scale with +1.2b reach, +4 Max Hearts, +35% melee damage and knockback resist."),
  VEX_FORM(
      CarePackageTier.NETHERITE,
      "Vex Form",
      "FEATHER",
      false,
      "Shrink to 0.72x scale with +35% Move Speed, +45% Damage and fall immunity (capped at 7 Hearts)."),
  SKY_BEACON_JUDGEMENT(
      CarePackageTier.NETHERITE,
      "Sky-Beacon Judgement",
      "BEACON",
      false,
      "Every 10s a glowing Beacon pillar locks onto the densest mob cluster (1.5s tell) and strikes it."),
  RECALL_HOURGLASS(
      CarePackageTier.NETHERITE,
      "Recall Hourglass",
      "CLOCK",
      false,
      "Once every 45s, lethal damage rewinds you 3 seconds back to your previous spot with 60% HP."),
  NETHERITE_CRUCIBLE(
      CarePackageTier.NETHERITE,
      "Netherite Crucible",
      "NETHERITE_INGOT",
      false,
      "Sacrifice 3 Max Hearts for a permanent blazing aura scorching nearby mobs and +50% weapon damage."),
  THUNDERHEAD_MANTLE(
      CarePackageTier.NETHERITE,
      "Thunderhead Mantle",
      "TRIDENT",
      false,
      "Every 6th hit calls a rolling lightning storm across up to 6 wave mobs (block and fire safe).");

  private final CarePackageTier tier;
  private final String title;
  private final String icon;
  private final boolean repeatable;
  private final String description;

  CarePackagePerk(
      CarePackageTier tier, String title, String icon, boolean repeatable, String description) {
    this.tier = tier;
    this.title = title;
    this.icon = icon;
    this.repeatable = repeatable;
    this.description = description;
  }

  public CarePackageTier tier() {
    return tier;
  }

  public String title() {
    return title;
  }

  public String icon() {
    return icon;
  }

  public boolean repeatable() {
    return repeatable;
  }

  public String description() {
    return description;
  }

  /** Size-altering forms are mutually exclusive so they never conflict on the same fighter. */
  public Optional<CarePackagePerk> conflictsWith() {
    return switch (this) {
      case COLOSSUS_FRAME -> Optional.of(VEX_FORM);
      case VEX_FORM -> Optional.of(COLOSSUS_FRAME);
      default -> Optional.empty();
    };
  }

  public static List<CarePackagePerk> inTier(CarePackageTier tier) {
    return java.util.Arrays.stream(values()).filter(perk -> perk.tier == tier).toList();
  }
}
