package com.shepherdjerred.thestorm.arena.domain.survival;

import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.AUGMENTATION;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.BANKING;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.BOON;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.BOONS;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.BOSS;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.BOSS_MECHANICS;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.BOX;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.CAST;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.CLASSES;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.COMBAT;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.CRAFTING;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.DEFENSES;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.DROP;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.ENCHANTING;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.ENCOUNTER;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.ENCOUNTERS;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.ENTRY;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.EQUIPMENT;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.EQUIPMENT_EFFECTS;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.GATHERING;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.NODE_UPGRADES;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.PICKUPS;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.PLANE;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.POWER;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.RARITY;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.REVIVAL;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.ROUTES;
import static com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.SPECIALIZATIONS;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/** The feature dependency catalog also powers the browsable survivor handbook. */
public final class SurvivalTutorials {
  private SurvivalTutorials() {}

  public static TutorialGraph catalog() {
    var tips = new ArrayList<TutorialGraph.Tip>();
    core(tips, ENTRY, ArenaCopy.survivalTutorialEntry());
    core(tips, CLASSES, ArenaCopy.survivalTutorialClasses(), ENTRY);
    core(tips, SPECIALIZATIONS, ArenaCopy.survivalTutorialSpecializations(), CLASSES);
    core(tips, COMBAT, ArenaCopy.survivalTutorialCombat(), ENTRY);
    core(tips, GATHERING, ArenaCopy.survivalTutorialGathering(), ENTRY);
    core(tips, CRAFTING, ArenaCopy.survivalTutorialCrafting(), GATHERING);
    core(tips, ENCHANTING, ArenaCopy.survivalTutorialEnchanting(), CRAFTING);
    core(tips, BANKING, ArenaCopy.survivalTutorialBanking(), GATHERING);
    core(tips, NODE_UPGRADES, ArenaCopy.survivalTutorialNodeUpgrades(), GATHERING);
    core(tips, PICKUPS, ArenaCopy.survivalTutorialPickups(), COMBAT);
    core(tips, ENCOUNTERS, ArenaCopy.survivalTutorialEncounters(), COMBAT);
    core(tips, BOSS_MECHANICS, ArenaCopy.survivalTutorialBossMechanics(), ENCOUNTERS);
    core(tips, REVIVAL, ArenaCopy.survivalTutorialRevival(), COMBAT);
    core(tips, ROUTES, ArenaCopy.survivalTutorialRoutes(), COMBAT);
    core(tips, DEFENSES, ArenaCopy.survivalTutorialDefenses(), ROUTES);
    core(tips, POWER, ArenaCopy.survivalTutorialPower(), ROUTES);
    core(tips, BOONS, ArenaCopy.survivalTutorialBoons(), POWER);
    core(tips, BOX, ArenaCopy.survivalTutorialBox(), POWER);
    core(tips, RARITY, ArenaCopy.survivalTutorialRarity(), BOX);
    core(tips, EQUIPMENT_EFFECTS, ArenaCopy.survivalTutorialEquipmentEffects(), RARITY);
    core(tips, PLANE, ArenaCopy.survivalTutorialPlane(), POWER);
    core(tips, AUGMENTATION, ArenaCopy.survivalTutorialAugmentation(), PLANE, ENCHANTING);
    for (var event : EncounterDirector.Event.values())
      child(tips, new TutorialKey(ENCOUNTER, event.name()), ENCOUNTERS, encounter(event));
    for (var boss :
        List.of(
            "gale-sovereign", "hexmaster", "ravager", "heartwood", "warden", "furnace-colossus"))
      child(tips, new TutorialKey(BOSS, boss), BOSS_MECHANICS, boss(boss));
    for (var shape : BossMechanics.Shape.values())
      child(
          tips,
          new TutorialKey(CAST, shape.name()),
          BOSS_MECHANICS,
          shape.label() + ": " + shape(shape));
    for (var boon : SurvivalPerk.values())
      child(
          tips,
          new TutorialKey(BOON, boon.name()),
          BOONS,
          boon.title() + ": " + boon.description());
    for (var drop : SurvivalDrop.values())
      child(
          tips,
          new TutorialKey(DROP, drop.name()),
          PICKUPS,
          drop.title() + ": " + drop.description());
    for (var gear : LegendaryWeapon.values())
      child(
          tips,
          new TutorialKey(EQUIPMENT, gear.name()),
          EQUIPMENT_EFFECTS,
          gear.name().replace('_', ' ') + ": " + equipment(gear));
    return new TutorialGraph(tips);
  }

  private static void core(
      List<TutorialGraph.Tip> tips,
      TutorialKey.Topic topic,
      String text,
      TutorialKey.Topic... parents) {
    tips.add(
        new TutorialGraph.Tip(
            TutorialKey.of(topic),
            text,
            java.util.Arrays.stream(parents)
                .map(TutorialKey::of)
                .collect(java.util.stream.Collectors.toUnmodifiableSet())));
  }

  private static void child(
      List<TutorialGraph.Tip> tips, TutorialKey key, TutorialKey.Topic parent, String text) {
    tips.add(new TutorialGraph.Tip(key, text, Set.of(TutorialKey.of(parent))));
  }

  private static String encounter(EncounterDirector.Event event) {
    return switch (event) {
      case HORDE -> ArenaCopy.survivalTutorialEncounterHorde();
      case ILLAGER_SIEGE -> ArenaCopy.survivalTutorialEncounterIllagerSiege();
      case OMINOUS_TRIAL -> ArenaCopy.survivalTutorialEncounterOminousTrial();
      case MOUNTED_ASSAULT -> ArenaCopy.survivalTutorialEncounterMountedAssault();
      case PALE_INCURSION -> ArenaCopy.survivalTutorialEncounterPaleIncursion();
      case NETHER_BREACH -> ArenaCopy.survivalTutorialEncounterNetherBreach();
    };
  }

  private static String boss(String id) {
    return switch (id) {
      case "gale-sovereign" -> ArenaCopy.survivalTutorialBossGaleSovereign();
      case "hexmaster" -> ArenaCopy.survivalTutorialBossHexmaster();
      case "ravager" -> ArenaCopy.survivalTutorialBossRavager();
      case "heartwood" -> ArenaCopy.survivalTutorialBossHeartwood();
      case "warden" -> ArenaCopy.survivalTutorialBossWarden();
      case "furnace-colossus" -> ArenaCopy.survivalTutorialBossFurnaceColossus();
      default -> throw new IllegalArgumentException("Unknown tutorial boss");
    };
  }

  private static String shape(BossMechanics.Shape shape) {
    return switch (shape) {
      case WIND_LANES, HEATED_FLOOR -> ArenaCopy.survivalTutorialShapeLanes();
      case CHARGE, SONIC_ZONE -> ArenaCopy.survivalTutorialShapeNarrowLane();
      case FANG_CROSS, ENTANGLE -> ArenaCopy.survivalTutorialShapeCross();
      case VORTEX, SONIC_RIPPLES, COOLANT, WARDED_ADDS, HEART_SHIFT ->
          ArenaCopy.survivalTutorialShapeRing();
      case ROOTS, RITUAL, SILENCE, SLAG -> ArenaCopy.survivalTutorialShapeCircle();
      case SLAM -> ArenaCopy.survivalTutorialShapeSlam();
      case WIND_BARRAGE, DEBRIS -> ArenaCopy.survivalTutorialShapeBarrage();
    };
  }

  private static String equipment(LegendaryWeapon gear) {
    return switch (gear) {
      case STORMCALLER -> ArenaCopy.survivalTutorialEquipStormcaller();
      case FROSTBITE -> ArenaCopy.survivalTutorialEquipFrostbite();
      case WHIRLWIND -> ArenaCopy.survivalTutorialEquipWhirlwind();
      case TIDEBREAKER -> ArenaCopy.survivalTutorialEquipTidebreaker();
      case GRAVITON -> ArenaCopy.survivalTutorialEquipGraviton();
      case RIFTBLADE -> ArenaCopy.survivalTutorialEquipRiftblade();
      case REPEATER -> ArenaCopy.survivalTutorialEquipRepeater();
      case COPPERGUARD -> ArenaCopy.survivalTutorialEquipCopperguard();
      case BRIARPLATE -> ArenaCopy.survivalTutorialEquipBriarplate();
      case TRAILWARDEN -> ArenaCopy.survivalTutorialEquipTrailwarden();
      case STORMGLASS -> ArenaCopy.survivalTutorialEquipStormglass();
      case WAYFARER -> ArenaCopy.survivalTutorialEquipWayfarer();
      case ECHOHEART -> ArenaCopy.survivalTutorialEquipEchoheart();
      case FAULTLINE -> ArenaCopy.survivalTutorialEquipFaultline();
    };
  }
}
