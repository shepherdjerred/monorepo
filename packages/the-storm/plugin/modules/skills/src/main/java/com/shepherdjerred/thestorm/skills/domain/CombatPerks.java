package com.shepherdjerred.thestorm.skills.domain;

import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.pct;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.plusPct;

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
            "Rupture Bleed",
            "Sword strikes can inflict bleeding damage over time."),
        lv ->
            String.format(
                "%s (%d ticks)",
                pct(SkillPerks.bleedChance(lv), "bleed"), SkillPerks.bleedTicks(lv)));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "swords_counter",
            "Counter Attack",
            "Chance to reflect part of incoming melee damage back at attackers."),
        lv -> pct(lv / 5000.0, "counter chance"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "swords_blade_mastery",
            "Blade Mastery",
            "Passive bonus melee damage with swords against mobs."),
        lv -> plusPct(SkillPerks.combatDamageMultiplier(lv) - 1.0, "sword damage"));
    reg.spec1(
        s,
        new PerkMeta("swords_spec1_duelist", "Duelist", "Increases single-target sword damage."),
        lv -> plusPct(0.04 + lv / 12_500.0, "single-target damage"));
    reg.spec1(
        s,
        new PerkMeta(
            "swords_spec1_reaper",
            "Reaper",
            "Extends bleed duration and increases bleed trigger rate."),
        lv -> String.format("+2 ticks, %s", plusPct(0.05, "bleed chance")));
    reg.spec1(
        s,
        new PerkMeta(
            "swords_spec1_riposte",
            "Riposte",
            "Raises counter-attack probability and reflected damage."),
        lv -> plusPct(0.08 + lv / 10_000.0, "counter chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "swords_spec2_executioner",
            "Executioner",
            "Deals bonus damage to foes below 35% health."),
        lv -> plusPct(0.12 + lv / 8000.0, "execute damage"));
    reg.spec2(
        s,
        new PerkMeta(
            "swords_spec2_flurry",
            "Blade Flurry",
            "Sweeping sword strikes cleave additional damage to nearby foes."),
        lv -> plusPct(0.10 + lv / 10_000.0, "cleave damage"));
    reg.spec2(
        s,
        new PerkMeta(
            "swords_spec2_vanguard",
            "Vanguard",
            "Successful counter-attacks grant brief Resistance I."),
        lv -> String.format("Resistance I (%ds)", 2 + lv / 500));
  }

  private static void registerAxes(PerkRegistrar reg) {
    var s = Skill.AXES;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "axes_critical",
            "Critical Strikes",
            "Chance for axe swings to land heavy critical hits."),
        lv -> pct(SkillPerks.critChance(lv), "crit chance"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "axes_armor_impact",
            "Armor Impact",
            "Axe blows deal bonus damage against armored foes."),
        lv -> plusPct(lv / 5000.0, "armor shred"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "axes_heavy_cleave", "Heavy Cleave", "Passive axe damage scaling against mobs."),
        lv -> plusPct(SkillPerks.combatDamageMultiplier(lv) - 1.0, "axe damage"));
    reg.spec1(
        s,
        new PerkMeta(
            "axes_spec1_breaker",
            "Shield Breaker",
            "Amplifies shield disable duration and armor penetration."),
        lv -> plusPct(0.10 + lv / 8000.0, "armor impact"));
    reg.spec1(
        s,
        new PerkMeta(
            "axes_spec1_berserker", "Berserker", "Increases critical strike chance with axes."),
        lv -> plusPct(0.06 + lv / 10_000.0, "crit chance"));
    reg.spec1(
        s,
        new PerkMeta(
            "axes_spec1_cleaver",
            "Cleaver",
            "Deals splash damage to enemies adjacent to the primary target."),
        lv -> pct(0.20 + lv / 5000.0, "splash damage"));
    reg.spec2(
        s,
        new PerkMeta(
            "axes_spec2_juggernaut", "Juggernaut", "Increases critical hit damage multiplier."),
        lv -> plusPct(0.20 + lv / 5000.0, "crit damage"));
    reg.spec2(
        s,
        new PerkMeta(
            "axes_spec2_sunder", "Sunder", "Critical strikes briefly weaken target defense."),
        lv -> String.format("Weakness I (%ds)", 3 + lv / 300));
    reg.spec2(
        s,
        new PerkMeta(
            "axes_spec2_warlord",
            "Warlord",
            "Restores a small amount of health on mob kills with an axe."),
        lv -> String.format("+%.1f HP on kill", 1.0 + lv / 500.0));
  }

  private static void registerArchery(PerkRegistrar reg) {
    var s = Skill.ARCHERY;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "archery_skill_shot", "Skill Shot", "Increases bow and crossbow damage against mobs."),
        lv -> plusPct(SkillPerks.combatDamageMultiplier(lv) - 1.0, "arrow damage"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "archery_arrow_retrieval",
            "Arrow Retrieval",
            "Chance to recover arrows from defeated targets."),
        lv -> pct(SkillPerks.arrowRetrievalChance(lv), "retrieval chance"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "archery_daze",
            "Concussive Shot",
            "Chance to briefly slow and stagger struck targets."),
        lv -> pct(lv / 5000.0, "daze chance"));
    reg.spec1(
        s,
        new PerkMeta(
            "archery_spec1_sniper", "Sniper", "Deals bonus arrow damage at long distances."),
        lv -> plusPct(0.08 + lv / 8000.0, "long-range damage"));
    reg.spec1(
        s,
        new PerkMeta(
            "archery_spec1_ranger",
            "Ranger",
            "Boosts arrow retrieval and grants brief Speed after landing hits."),
        lv -> plusPct(0.12 + lv / 8000.0, "arrow retrieval"));
    reg.spec1(
        s,
        new PerkMeta(
            "archery_spec1_marksman", "Marksman", "Increases critical arrow strike chance."),
        lv -> pct(SkillPerks.critChance(lv), "arrow crit chance"));
    reg.spec2(
        s,
        new PerkMeta(
            "archery_spec2_piercing",
            "Piercing Volley",
            "Fully drawn shots pierce through an additional foe."),
        lv -> "+1 arrow pierce");
    reg.spec2(
        s,
        new PerkMeta(
            "archery_spec2_deadeye", "Deadeye", "Amplifies critical arrow damage multiplier."),
        lv -> plusPct(0.18 + lv / 6000.0, "crit damage"));
    reg.spec2(
        s,
        new PerkMeta(
            "archery_spec2_trapper",
            "Trapper",
            "Struck targets glow and take bonus follow-up damage."),
        lv -> String.format("Marked (%ds)", 4 + lv / 250));
  }

  private static void registerUnarmed(PerkRegistrar reg) {
    var s = Skill.UNARMED;
    reg.constant(
        s,
        25,
        new PerkMeta("unarmed_iron_arm", "Iron Arm", "Increases bare-handed strike damage."),
        lv -> String.format("+%.1f fist damage", 1.0 + lv / 250.0));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "unarmed_arrow_deflect",
            "Arrow Deflect",
            "Chance to swat away incoming arrows while bare-handed."),
        lv -> pct(lv / 4000.0, "deflect chance"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "unarmed_iron_grip",
            "Iron Grip",
            "Increases knockback resistance and bare-handed stagger."),
        lv -> plusPct(lv / 4000.0, "stagger force"));
    reg.spec1(
        s,
        new PerkMeta(
            "unarmed_spec1_brawler", "Brawler", "Further amplifies bare-handed combat damage."),
        lv -> plusPct(0.08 + lv / 8000.0, "unarmed damage"));
    reg.spec1(
        s,
        new PerkMeta("unarmed_spec1_monk", "Monk", "Increases arrow deflect and dodge synergy."),
        lv -> plusPct(0.08 + lv / 8000.0, "deflect & dodge"));
    reg.spec1(
        s,
        new PerkMeta(
            "unarmed_spec1_grappler",
            "Grappler",
            "Adds bonus knockback and slow on consecutive hits."),
        lv -> plusPct(0.15 + lv / 5000.0, "knockback"));
    reg.spec2(
        s,
        new PerkMeta(
            "unarmed_spec2_shockwave",
            "Shockwave Palm",
            "Heavy bare-handed hits release a short shockwave."),
        lv -> String.format("%.1fm shockwave", 2.5 + lv / 500.0));
    reg.spec2(
        s,
        new PerkMeta(
            "unarmed_spec2_unbreakable",
            "Unbreakable",
            "Landing a combo grants brief Absorption hearts."),
        lv -> String.format("Absorption I (%ds)", 3 + lv / 300));
    reg.spec2(
        s,
        new PerkMeta(
            "unarmed_spec2_tempest",
            "Tempest Fists",
            "Grants brief Haste during bare-handed combat."),
        lv -> String.format("Haste I (%ds)", 3 + lv / 250));
  }

  private static void registerTaming(PerkRegistrar reg) {
    var s = Skill.TAMING;
    reg.constant(
        s,
        25,
        new PerkMeta("taming_gore", "Gore", "Tamed wolves can inflict bleed on targets they bite."),
        lv -> pct(SkillPerks.bleedChance(lv), "companion bleed"));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "taming_thick_fur",
            "Thick Fur",
            "Reduces fire and environmental damage taken by tamed companions."),
        lv -> pct(0.15 + lv / 4000.0, "pet mitigation"));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "taming_holy_hound", "Holy Hound", "Companions resist poison and wither effects."),
        lv -> pct(0.25 + lv / 2000.0, "status resist"));
    reg.spec1(
        s,
        new PerkMeta(
            "taming_spec1_pack_leader",
            "Pack Leader",
            "Increases melee damage dealt by tamed companions."),
        lv -> plusPct(0.08 + lv / 8000.0, "pet damage"));
    reg.spec1(
        s,
        new PerkMeta(
            "taming_spec1_beast_warden",
            "Beast Warden",
            "Further reduces all damage taken by nearby companions."),
        lv -> plusPct(0.10 + lv / 8000.0, "pet damage reduction"));
    reg.spec1(
        s,
        new PerkMeta(
            "taming_spec1_houndmaster",
            "Houndmaster",
            "Companions regenerate health faster out of combat."),
        lv -> plusPct(0.20 + lv / 4000.0, "pet regen"));
    reg.spec2(
        s,
        new PerkMeta(
            "taming_spec2_alpha",
            "Alpha Bond",
            "Shares Speed and Strength buffs with nearby tamed pets."),
        lv -> String.format("%dm bond radius", 10 + lv / 100));
    reg.spec2(
        s,
        new PerkMeta(
            "taming_spec2_immortal_pack",
            "Guardian Spirit",
            "Companions survive a fatal blow with 2 hearts on a cooldown."),
        lv -> String.format("%ds pet save CD", Math.max(60, 180 - lv / 10)));
    reg.spec2(
        s,
        new PerkMeta(
            "taming_spec2_apex", "Apex Fang", "Companions gain critical strike chance on attacks."),
        lv -> pct(SkillPerks.critChance(lv), "pet crit chance"));
  }
}
