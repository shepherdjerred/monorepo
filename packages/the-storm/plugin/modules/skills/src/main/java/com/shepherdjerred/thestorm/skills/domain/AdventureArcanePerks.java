package com.shepherdjerred.thestorm.skills.domain;

import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.mult;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.pct;
import static com.shepherdjerred.thestorm.skills.domain.PerkRegistrar.val;

/** Perk definitions for the five Adventure and Arcane skills. */
final class AdventureArcanePerks {

  private AdventureArcanePerks() {}

  static void register(PerkRegistrar reg) {
    registerAcrobatics(reg);
    registerArcana(reg);
    registerExploration(reg);
    registerSeafaring(reg);
    registerTrading(reg);
  }

  private static void registerAcrobatics(PerkRegistrar reg) {
    var s = Skill.ACROBATICS;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "acrobatics_roll",
            SkillsCopy.perkAcrobaticsRollName(),
            SkillsCopy.perkAcrobaticsRollDescription()),
        lv ->
            SkillsCopy.perkAcrobaticsRollEffect(
                pct(SkillPerks.rollChance(lv)), pct(1.0 - SkillPerks.fallDamageMultiplier(lv))));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "acrobatics_dodge",
            SkillsCopy.perkAcrobaticsDodgeName(),
            SkillsCopy.perkAcrobaticsDodgeDescription()),
        lv -> SkillsCopy.perkAcrobaticsDodgeEffect(pct(SkillPerks.dodgeChance(lv))));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "acrobatics_feather_step",
            SkillsCopy.perkAcrobaticsFeatherStepName(),
            SkillsCopy.perkAcrobaticsFeatherStepDescription()),
        lv -> SkillsCopy.perkAcrobaticsFeatherStepEffect(pct(lv / 4000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "acrobatics_spec1_tumbler",
            SkillsCopy.perkAcrobaticsSpec1TumblerName(),
            SkillsCopy.perkAcrobaticsSpec1TumblerDescription()),
        lv -> SkillsCopy.perkAcrobaticsSpec1TumblerEffect(pct(0.10 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "acrobatics_spec1_evader",
            SkillsCopy.perkAcrobaticsSpec1EvaderName(),
            SkillsCopy.perkAcrobaticsSpec1EvaderDescription()),
        lv -> SkillsCopy.perkAcrobaticsSpec1EvaderEffect(pct(0.05 + lv / 10_000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "acrobatics_spec1_sprinter",
            SkillsCopy.perkAcrobaticsSpec1SprinterName(),
            SkillsCopy.perkAcrobaticsSpec1SprinterDescription()),
        lv -> SkillsCopy.perkAcrobaticsSpec1SprinterEffect(pct(0.10 + lv / 8000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "acrobatics_spec2_shadow_step",
            SkillsCopy.perkAcrobaticsSpec2ShadowStepName(),
            SkillsCopy.perkAcrobaticsSpec2ShadowStepDescription()),
        lv -> SkillsCopy.perkAcrobaticsSpec2ShadowStepEffect(2 + lv / 400));
    reg.spec2(
        s,
        new PerkMeta(
            "acrobatics_spec2_cat_fall",
            SkillsCopy.perkAcrobaticsSpec2CatFallName(),
            SkillsCopy.perkAcrobaticsSpec2CatFallDescription()),
        lv -> SkillsCopy.perkAcrobaticsSpec2CatFallEffect());
    reg.spec2(
        s,
        new PerkMeta(
            "acrobatics_spec2_windrunner",
            SkillsCopy.perkAcrobaticsSpec2WindrunnerName(),
            SkillsCopy.perkAcrobaticsSpec2WindrunnerDescription()),
        lv -> SkillsCopy.perkAcrobaticsSpec2WindrunnerEffect());
  }

  private static void registerArcana(PerkRegistrar reg) {
    var s = Skill.ARCANA;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "arcana_xp_attunement",
            SkillsCopy.perkArcanaXpAttunementName(),
            SkillsCopy.perkArcanaXpAttunementDescription()),
        lv -> SkillsCopy.perkArcanaXpAttunementEffect(pct(lv / 4000.0)));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "arcana_lapis_saver",
            SkillsCopy.perkArcanaLapisSaverName(),
            SkillsCopy.perkArcanaLapisSaverDescription()),
        lv -> SkillsCopy.perkArcanaLapisSaverEffect(pct(lv / 2500.0)));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "arcana_scroll_resonance",
            SkillsCopy.perkArcanaScrollResonanceName(),
            SkillsCopy.perkArcanaScrollResonanceDescription()),
        lv -> SkillsCopy.perkArcanaScrollResonanceEffect(pct(lv / 5000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "arcana_spec1_enchanter",
            SkillsCopy.perkArcanaSpec1EnchanterName(),
            SkillsCopy.perkArcanaSpec1EnchanterDescription()),
        lv -> SkillsCopy.perkArcanaSpec1EnchanterEffect(pct(0.10 + lv / 6000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "arcana_spec1_scribe",
            SkillsCopy.perkArcanaSpec1ScribeName(),
            SkillsCopy.perkArcanaSpec1ScribeDescription()),
        lv -> SkillsCopy.perkArcanaSpec1ScribeEffect(pct(0.12 + lv / 6000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "arcana_spec1_channeler",
            SkillsCopy.perkArcanaSpec1ChannelerName(),
            SkillsCopy.perkArcanaSpec1ChannelerDescription()),
        lv -> SkillsCopy.perkArcanaSpec1ChannelerEffect(pct(0.15 + lv / 5000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "arcana_spec2_overcharge",
            SkillsCopy.perkArcanaSpec2OverchargeName(),
            SkillsCopy.perkArcanaSpec2OverchargeDescription()),
        lv -> SkillsCopy.perkArcanaSpec2OverchargeEffect(pct(0.05 + lv / 12_500.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "arcana_spec2_leyline",
            SkillsCopy.perkArcanaSpec2LeylineName(),
            SkillsCopy.perkArcanaSpec2LeylineDescription()),
        lv -> SkillsCopy.perkArcanaSpec2LeylineEffect(pct(0.08 + lv / 10_000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "arcana_spec2_archmage",
            SkillsCopy.perkArcanaSpec2ArchmageName(),
            SkillsCopy.perkArcanaSpec2ArchmageDescription()),
        lv -> SkillsCopy.perkArcanaSpec2ArchmageEffect(pct(0.08 + lv / 8000.0)));
  }

  private static void registerExploration(PerkRegistrar reg) {
    var s = Skill.EXPLORATION;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "exploration_trailblazer",
            SkillsCopy.perkExplorationTrailblazerName(),
            SkillsCopy.perkExplorationTrailblazerDescription()),
        lv -> SkillsCopy.perkExplorationTrailblazerEffect(pct(lv / 4000.0)));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "exploration_loot_luck",
            SkillsCopy.perkExplorationLootLuckName(),
            SkillsCopy.perkExplorationLootLuckDescription()),
        lv -> SkillsCopy.perkExplorationLootLuckEffect(val(SkillPerks.explorationLuckBonus(lv))));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "exploration_cartographer",
            SkillsCopy.perkExplorationCartographerName(),
            SkillsCopy.perkExplorationCartographerDescription()),
        lv -> SkillsCopy.perkExplorationCartographerEffect(12 + lv / 100));
    reg.spec1(
        s,
        new PerkMeta(
            "exploration_spec1_scout",
            SkillsCopy.perkExplorationSpec1ScoutName(),
            SkillsCopy.perkExplorationSpec1ScoutDescription()),
        lv -> SkillsCopy.perkExplorationSpec1ScoutEffect(pct(0.04 + lv / 12_500.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "exploration_spec1_delver",
            SkillsCopy.perkExplorationSpec1DelverName(),
            SkillsCopy.perkExplorationSpec1DelverDescription()),
        lv ->
            SkillsCopy.perkExplorationSpec1DelverEffect(
                val(0.5 + SkillPerks.explorationLuckBonus(lv) * 0.5)));
    reg.spec1(
        s,
        new PerkMeta(
            "exploration_spec1_nomad",
            SkillsCopy.perkExplorationSpec1NomadName(),
            SkillsCopy.perkExplorationSpec1NomadDescription()),
        lv -> SkillsCopy.perkExplorationSpec1NomadEffect(pct(0.12 + lv / 6000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "exploration_spec2_relic_hunter",
            SkillsCopy.perkExplorationSpec2RelicHunterName(),
            SkillsCopy.perkExplorationSpec2RelicHunterDescription()),
        lv -> SkillsCopy.perkExplorationSpec2RelicHunterEffect(pct(0.15 + lv / 5000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "exploration_spec2_waystone",
            SkillsCopy.perkExplorationSpec2WaystoneName(),
            SkillsCopy.perkExplorationSpec2WaystoneDescription()),
        lv -> SkillsCopy.perkExplorationSpec2WaystoneEffect(5 + lv / 200));
    reg.spec2(
        s,
        new PerkMeta(
            "exploration_spec2_horizon",
            SkillsCopy.perkExplorationSpec2HorizonName(),
            SkillsCopy.perkExplorationSpec2HorizonDescription()),
        lv -> SkillsCopy.perkExplorationSpec2HorizonEffect(15 + lv / 50));
  }

  private static void registerSeafaring(PerkRegistrar reg) {
    var s = Skill.SEAFARING;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "seafaring_lung_capacity",
            SkillsCopy.perkSeafaringLungCapacityName(),
            SkillsCopy.perkSeafaringLungCapacityDescription()),
        lv ->
            SkillsCopy.perkSeafaringLungCapacityEffect(
                mult(SkillPerks.seafaringBreathMultiplier(lv))));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "seafaring_current_rider",
            SkillsCopy.perkSeafaringCurrentRiderName(),
            SkillsCopy.perkSeafaringCurrentRiderDescription()),
        lv ->
            SkillsCopy.perkSeafaringCurrentRiderEffect(
                mult(SkillPerks.seafaringSpeedMultiplier(lv))));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "seafaring_ocean_grace",
            SkillsCopy.perkSeafaringOceanGraceName(),
            SkillsCopy.perkSeafaringOceanGraceDescription()),
        lv -> SkillsCopy.perkSeafaringOceanGraceEffect(pct(lv / 4000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "seafaring_spec1_helmsman",
            SkillsCopy.perkSeafaringSpec1HelmsmanName(),
            SkillsCopy.perkSeafaringSpec1HelmsmanDescription()),
        lv -> SkillsCopy.perkSeafaringSpec1HelmsmanEffect(pct(0.08 + lv / 8000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "seafaring_spec1_diver",
            SkillsCopy.perkSeafaringSpec1DiverName(),
            SkillsCopy.perkSeafaringSpec1DiverDescription()),
        lv -> SkillsCopy.perkSeafaringSpec1DiverEffect(pct(0.15 + lv / 5000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "seafaring_spec1_corsair",
            SkillsCopy.perkSeafaringSpec1CorsairName(),
            SkillsCopy.perkSeafaringSpec1CorsairDescription()),
        lv -> SkillsCopy.perkSeafaringSpec1CorsairEffect(pct(0.10 + lv / 8000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "seafaring_spec2_abyssal",
            SkillsCopy.perkSeafaringSpec2AbyssalName(),
            SkillsCopy.perkSeafaringSpec2AbyssalDescription()),
        lv -> SkillsCopy.perkSeafaringSpec2AbyssalEffect());
    reg.spec2(
        s,
        new PerkMeta(
            "seafaring_spec2_tempest_sail",
            SkillsCopy.perkSeafaringSpec2TempestSailName(),
            SkillsCopy.perkSeafaringSpec2TempestSailDescription()),
        lv -> SkillsCopy.perkSeafaringSpec2TempestSailEffect(pct(0.12 + lv / 6000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "seafaring_spec2_tidecaller",
            SkillsCopy.perkSeafaringSpec2TidecallerName(),
            SkillsCopy.perkSeafaringSpec2TidecallerDescription()),
        lv -> SkillsCopy.perkSeafaringSpec2TidecallerEffect(pct(0.12 + lv / 6000.0)));
  }

  private static void registerTrading(PerkRegistrar reg) {
    var s = Skill.TRADING;
    reg.constant(
        s,
        25,
        new PerkMeta(
            "trading_haggler",
            SkillsCopy.perkTradingHagglerName(),
            SkillsCopy.perkTradingHagglerDescription()),
        lv -> SkillsCopy.perkTradingHagglerEffect(pct(SkillPerks.tradingDiscountFraction(lv))));
    reg.constant(
        s,
        100,
        new PerkMeta(
            "trading_barter_bonus",
            SkillsCopy.perkTradingBarterBonusName(),
            SkillsCopy.perkTradingBarterBonusDescription()),
        lv ->
            SkillsCopy.perkTradingBarterBonusEffect(pct(SkillPerks.tradingBarterBonusChance(lv))));
    reg.constant(
        s,
        400,
        new PerkMeta(
            "trading_guild_favor",
            SkillsCopy.perkTradingGuildFavorName(),
            SkillsCopy.perkTradingGuildFavorDescription()),
        lv -> SkillsCopy.perkTradingGuildFavorEffect(pct(lv / 4000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "trading_spec1_broker",
            SkillsCopy.perkTradingSpec1BrokerName(),
            SkillsCopy.perkTradingSpec1BrokerDescription()),
        lv -> SkillsCopy.perkTradingSpec1BrokerEffect(pct(0.05 + lv / 10_000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "trading_spec1_appraiser",
            SkillsCopy.perkTradingSpec1AppraiserName(),
            SkillsCopy.perkTradingSpec1AppraiserDescription()),
        lv -> SkillsCopy.perkTradingSpec1AppraiserEffect(pct(0.15 + lv / 5000.0)));
    reg.spec1(
        s,
        new PerkMeta(
            "trading_spec1_caravan",
            SkillsCopy.perkTradingSpec1CaravanName(),
            SkillsCopy.perkTradingSpec1CaravanDescription()),
        lv -> SkillsCopy.perkTradingSpec1CaravanEffect(pct(0.08 + lv / 8000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "trading_spec2_magnate",
            SkillsCopy.perkTradingSpec2MagnateName(),
            SkillsCopy.perkTradingSpec2MagnateDescription()),
        lv -> SkillsCopy.perkTradingSpec2MagnateEffect(pct(0.10 + lv / 8000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "trading_spec2_golden_touch",
            SkillsCopy.perkTradingSpec2GoldenTouchName(),
            SkillsCopy.perkTradingSpec2GoldenTouchDescription()),
        lv -> SkillsCopy.perkTradingSpec2GoldenTouchEffect(pct(0.10 + lv / 8000.0)));
    reg.spec2(
        s,
        new PerkMeta(
            "trading_spec2_patron",
            SkillsCopy.perkTradingSpec2PatronName(),
            SkillsCopy.perkTradingSpec2PatronDescription()),
        lv -> SkillsCopy.perkTradingSpec2PatronEffect(pct(0.20 + lv / 4000.0)));
  }
}
