package com.shepherdjerred.thestorm.skills.domain;

import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.dec1;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.pct;

/** Perk definitions for the five Combat skills. */
final class CombatPerks {

  private CombatPerks() {}

  static void register(PerkRegistrar reg) {
    registerSwords(reg);
    registerAxes(reg);
    registerArchery(reg);
    registerUnarmed(reg);
    registerTaming(reg);
  }

  private static void registerSwords(PerkRegistrar reg) {
    var s = Skill.SWORDS;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "swords_bleed",
            SkillsCopy.perkSwordsBleedName(),
            SkillsCopy.perkSwordsBleedDescription()),
        lv ->
            SkillsCopy.perkSwordsBleedEffect(
                pct(SkillPerks.bleedChance(lv)), SkillPerks.bleedTicks(lv)));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "swords_counter",
            SkillsCopy.perkSwordsCounterName(),
            SkillsCopy.perkSwordsCounterDescription()),
        lv -> SkillsCopy.perkSwordsCounterEffect(pct(lv / 5000.0)));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "swords_blade_mastery",
            SkillsCopy.perkSwordsBladeMasteryName(),
            SkillsCopy.perkSwordsBladeMasteryDescription()),
        lv ->
            SkillsCopy.perkSwordsBladeMasteryEffect(
                pct(SkillPerks.combatDamageMultiplier(lv) - 1.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "swords_spec1_duelist",
            SkillsCopy.perkSwordsSpec1DuelistName(),
            SkillsCopy.perkSwordsSpec1DuelistDescription()),
        lv -> SkillsCopy.perkSwordsSpec1DuelistEffect(pct(0.04 + lv / 12_500.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "swords_spec1_reaper",
            SkillsCopy.perkSwordsSpec1ReaperName(),
            SkillsCopy.perkSwordsSpec1ReaperDescription()),
        lv -> SkillsCopy.perkSwordsSpec1ReaperEffect(pct(0.05)));
    reg.spec1(
        s,
        new PerkMeta(
            "swords_spec1_riposte",
            SkillsCopy.perkSwordsSpec1RiposteName(),
            SkillsCopy.perkSwordsSpec1RiposteDescription()),
        lv -> SkillsCopy.perkSwordsSpec1RiposteEffect(pct(0.08 + lv / 10_000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "swords_spec2_executioner",
            SkillsCopy.perkSwordsSpec2ExecutionerName(),
            SkillsCopy.perkSwordsSpec2ExecutionerDescription()),
        lv -> SkillsCopy.perkSwordsSpec2ExecutionerEffect(pct(0.12 + lv / 8000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "swords_spec2_flurry",
            SkillsCopy.perkSwordsSpec2FlurryName(),
            SkillsCopy.perkSwordsSpec2FlurryDescription()),
        lv -> SkillsCopy.perkSwordsSpec2FlurryEffect(pct(0.10 + lv / 10_000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "swords_spec2_vanguard",
            SkillsCopy.perkSwordsSpec2VanguardName(),
            SkillsCopy.perkSwordsSpec2VanguardDescription()),
        lv -> SkillsCopy.perkSwordsSpec2VanguardEffect(2 + lv / 500));
  }

  private static void registerAxes(PerkRegistrar reg) {
    var s = Skill.AXES;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "axes_critical",
            SkillsCopy.perkAxesCriticalName(),
            SkillsCopy.perkAxesCriticalDescription()),
        lv -> SkillsCopy.perkAxesCriticalEffect(pct(SkillPerks.critChance(lv))));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "axes_armor_impact",
            SkillsCopy.perkAxesArmorImpactName(),
            SkillsCopy.perkAxesArmorImpactDescription()),
        lv -> SkillsCopy.perkAxesArmorImpactEffect(pct(lv / 5000.0)));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "axes_heavy_cleave",
            SkillsCopy.perkAxesHeavyCleaveName(),
            SkillsCopy.perkAxesHeavyCleaveDescription()),
        lv ->
            SkillsCopy.perkAxesHeavyCleaveEffect(pct(SkillPerks.combatDamageMultiplier(lv) - 1.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "axes_spec1_breaker",
            SkillsCopy.perkAxesSpec1BreakerName(),
            SkillsCopy.perkAxesSpec1BreakerDescription()),
        lv -> SkillsCopy.perkAxesSpec1BreakerEffect(pct(0.10 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "axes_spec1_berserker",
            SkillsCopy.perkAxesSpec1BerserkerName(),
            SkillsCopy.perkAxesSpec1BerserkerDescription()),
        lv -> SkillsCopy.perkAxesSpec1BerserkerEffect(pct(0.06 + lv / 10_000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "axes_spec1_cleaver",
            SkillsCopy.perkAxesSpec1CleaverName(),
            SkillsCopy.perkAxesSpec1CleaverDescription()),
        lv -> SkillsCopy.perkAxesSpec1CleaverEffect(pct(0.20 + lv / 5000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "axes_spec2_juggernaut",
            SkillsCopy.perkAxesSpec2JuggernautName(),
            SkillsCopy.perkAxesSpec2JuggernautDescription()),
        lv -> SkillsCopy.perkAxesSpec2JuggernautEffect(pct(0.20 + lv / 5000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "axes_spec2_sunder",
            SkillsCopy.perkAxesSpec2SunderName(),
            SkillsCopy.perkAxesSpec2SunderDescription()),
        lv -> SkillsCopy.perkAxesSpec2SunderEffect(3 + lv / 300));
    reg.spec2(
        s,
        new PerkMeta(
            "axes_spec2_warlord",
            SkillsCopy.perkAxesSpec2WarlordName(),
            SkillsCopy.perkAxesSpec2WarlordDescription()),
        lv -> SkillsCopy.perkAxesSpec2WarlordEffect(dec1(1.0 + lv / 500.0)));
  }

  private static void registerArchery(PerkRegistrar reg) {
    var s = Skill.ARCHERY;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "archery_skill_shot",
            SkillsCopy.perkArcherySkillShotName(),
            SkillsCopy.perkArcherySkillShotDescription()),
        lv ->
            SkillsCopy.perkArcherySkillShotEffect(
                pct(SkillPerks.combatDamageMultiplier(lv) - 1.0)));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "archery_arrow_retrieval",
            SkillsCopy.perkArcheryArrowRetrievalName(),
            SkillsCopy.perkArcheryArrowRetrievalDescription()),
        lv -> SkillsCopy.perkArcheryArrowRetrievalEffect(pct(SkillPerks.arrowRetrievalChance(lv))));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "archery_daze",
            SkillsCopy.perkArcheryDazeName(),
            SkillsCopy.perkArcheryDazeDescription()),
        lv -> SkillsCopy.perkArcheryDazeEffect(pct(lv / 5000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "archery_spec1_sniper",
            SkillsCopy.perkArcherySpec1SniperName(),
            SkillsCopy.perkArcherySpec1SniperDescription()),
        lv -> SkillsCopy.perkArcherySpec1SniperEffect(pct(0.08 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "archery_spec1_ranger",
            SkillsCopy.perkArcherySpec1RangerName(),
            SkillsCopy.perkArcherySpec1RangerDescription()),
        lv -> SkillsCopy.perkArcherySpec1RangerEffect(pct(0.12 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "archery_spec1_marksman",
            SkillsCopy.perkArcherySpec1MarksmanName(),
            SkillsCopy.perkArcherySpec1MarksmanDescription()),
        lv -> SkillsCopy.perkArcherySpec1MarksmanEffect(pct(SkillPerks.critChance(lv))));
    reg.spec2(
        s,
        new PerkMeta(
            "archery_spec2_piercing",
            SkillsCopy.perkArcherySpec2PiercingName(),
            SkillsCopy.perkArcherySpec2PiercingDescription()),
        lv -> SkillsCopy.perkArcherySpec2PiercingEffect());
    reg.spec2(
        s,
        new PerkMeta(
            "archery_spec2_deadeye",
            SkillsCopy.perkArcherySpec2DeadeyeName(),
            SkillsCopy.perkArcherySpec2DeadeyeDescription()),
        lv -> SkillsCopy.perkArcherySpec2DeadeyeEffect(pct(0.18 + lv / 6000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "archery_spec2_trapper",
            SkillsCopy.perkArcherySpec2TrapperName(),
            SkillsCopy.perkArcherySpec2TrapperDescription()),
        lv -> SkillsCopy.perkArcherySpec2TrapperEffect(4 + lv / 250));
  }

  private static void registerUnarmed(PerkRegistrar reg) {
    var s = Skill.UNARMED;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "unarmed_iron_arm",
            SkillsCopy.perkUnarmedIronArmName(),
            SkillsCopy.perkUnarmedIronArmDescription()),
        lv -> SkillsCopy.perkUnarmedIronArmEffect(dec1(1.0 + lv / 250.0)));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "unarmed_arrow_deflect",
            SkillsCopy.perkUnarmedArrowDeflectName(),
            SkillsCopy.perkUnarmedArrowDeflectDescription()),
        lv -> SkillsCopy.perkUnarmedArrowDeflectEffect(pct(lv / 4000.0)));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "unarmed_iron_grip",
            SkillsCopy.perkUnarmedIronGripName(),
            SkillsCopy.perkUnarmedIronGripDescription()),
        lv -> SkillsCopy.perkUnarmedIronGripEffect(pct(lv / 4000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "unarmed_spec1_brawler",
            SkillsCopy.perkUnarmedSpec1BrawlerName(),
            SkillsCopy.perkUnarmedSpec1BrawlerDescription()),
        lv -> SkillsCopy.perkUnarmedSpec1BrawlerEffect(pct(0.08 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "unarmed_spec1_monk",
            SkillsCopy.perkUnarmedSpec1MonkName(),
            SkillsCopy.perkUnarmedSpec1MonkDescription()),
        lv -> SkillsCopy.perkUnarmedSpec1MonkEffect(pct(0.08 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "unarmed_spec1_grappler",
            SkillsCopy.perkUnarmedSpec1GrapplerName(),
            SkillsCopy.perkUnarmedSpec1GrapplerDescription()),
        lv -> SkillsCopy.perkUnarmedSpec1GrapplerEffect(pct(0.15 + lv / 5000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "unarmed_spec2_shockwave",
            SkillsCopy.perkUnarmedSpec2ShockwaveName(),
            SkillsCopy.perkUnarmedSpec2ShockwaveDescription()),
        lv -> SkillsCopy.perkUnarmedSpec2ShockwaveEffect(dec1(2.5 + lv / 500.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "unarmed_spec2_unbreakable",
            SkillsCopy.perkUnarmedSpec2UnbreakableName(),
            SkillsCopy.perkUnarmedSpec2UnbreakableDescription()),
        lv -> SkillsCopy.perkUnarmedSpec2UnbreakableEffect(3 + lv / 300));
    reg.spec2(
        s,
        new PerkMeta(
            "unarmed_spec2_tempest",
            SkillsCopy.perkUnarmedSpec2TempestName(),
            SkillsCopy.perkUnarmedSpec2TempestDescription()),
        lv -> SkillsCopy.perkUnarmedSpec2TempestEffect(3 + lv / 250));
  }

  private static void registerTaming(PerkRegistrar reg) {
    var s = Skill.TAMING;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "taming_gore", SkillsCopy.perkTamingGoreName(), SkillsCopy.perkTamingGoreDescription()),
        lv -> SkillsCopy.perkTamingGoreEffect(pct(SkillPerks.bleedChance(lv))));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "taming_thick_fur",
            SkillsCopy.perkTamingThickFurName(),
            SkillsCopy.perkTamingThickFurDescription()),
        lv -> SkillsCopy.perkTamingThickFurEffect(pct(0.15 + lv / 4000.0)));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "taming_holy_hound",
            SkillsCopy.perkTamingHolyHoundName(),
            SkillsCopy.perkTamingHolyHoundDescription()),
        lv -> SkillsCopy.perkTamingHolyHoundEffect(pct(0.25 + lv / 2000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "taming_spec1_pack_leader",
            SkillsCopy.perkTamingSpec1PackLeaderName(),
            SkillsCopy.perkTamingSpec1PackLeaderDescription()),
        lv -> SkillsCopy.perkTamingSpec1PackLeaderEffect(pct(0.08 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "taming_spec1_beast_warden",
            SkillsCopy.perkTamingSpec1BeastWardenName(),
            SkillsCopy.perkTamingSpec1BeastWardenDescription()),
        lv -> SkillsCopy.perkTamingSpec1BeastWardenEffect(pct(0.10 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "taming_spec1_houndmaster",
            SkillsCopy.perkTamingSpec1HoundmasterName(),
            SkillsCopy.perkTamingSpec1HoundmasterDescription()),
        lv -> SkillsCopy.perkTamingSpec1HoundmasterEffect(pct(0.20 + lv / 4000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "taming_spec2_alpha",
            SkillsCopy.perkTamingSpec2AlphaName(),
            SkillsCopy.perkTamingSpec2AlphaDescription()),
        lv -> SkillsCopy.perkTamingSpec2AlphaEffect(10 + lv / 100));
    reg.spec2(
        s,
        new PerkMeta(
            "taming_spec2_immortal_pack",
            SkillsCopy.perkTamingSpec2ImmortalPackName(),
            SkillsCopy.perkTamingSpec2ImmortalPackDescription()),
        lv -> SkillsCopy.perkTamingSpec2ImmortalPackEffect(Math.max(60, 180 - lv / 10)));
    reg.spec2(
        s,
        new PerkMeta(
            "taming_spec2_apex",
            SkillsCopy.perkTamingSpec2ApexName(),
            SkillsCopy.perkTamingSpec2ApexDescription()),
        lv -> SkillsCopy.perkTamingSpec2ApexEffect(pct(SkillPerks.critChance(lv))));
  }
}
