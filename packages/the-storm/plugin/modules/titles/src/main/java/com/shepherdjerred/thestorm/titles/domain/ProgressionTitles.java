package com.shepherdjerred.thestorm.titles.domain;

import java.util.List;

/** Built-in progression titles, appended in catalog order. */
final class ProgressionTitles {

  private ProgressionTitles() {}

  static void addEarly(List<TitleDefinition> titles) {
    addPowerLevelTitles(titles);
    addTrackTitles(titles);
    addPlaytimeTitles(titles);
    addAdvancementTitles(titles);
    addQuestAndArenaTitles(titles);
  }

  static void addLate(List<TitleDefinition> titles) {
    addSkillTitles(titles);
    addPermissionTitles(titles);
  }

  private static void addPowerLevelTitles(List<TitleDefinition> titles) {
    titles.add(
        globalTitle(
            "veteran",
            TitlesCopy.definitionsTitleVeteranName(),
            TitlesCopy.definitionsTitleVeteranMini(),
            new TitleMeta(
                TitleSource.POWER_LEVEL, TitlesCopy.definitionsTitleVeteranHint(), "", 1_000)));
    titles.add(
        globalTitle(
            "champion",
            TitlesCopy.definitionsTitleChampionName(),
            TitlesCopy.definitionsTitleChampionMini(),
            new TitleMeta(
                TitleSource.POWER_LEVEL, TitlesCopy.definitionsTitleChampionHint(), "", 5_000)));
    titles.add(
        globalTitle(
            "stormforged",
            TitlesCopy.definitionsTitleStormforgedName(),
            TitlesCopy.definitionsTitleStormforgedMini(),
            new TitleMeta(
                TitleSource.POWER_LEVEL,
                TitlesCopy.definitionsTitleStormforgedHint(),
                "",
                10_000)));
    titles.add(
        globalTitle(
            "ascendant",
            TitlesCopy.definitionsTitleAscendantName(),
            TitlesCopy.definitionsTitleAscendantMini(),
            new TitleMeta(
                TitleSource.POWER_LEVEL, TitlesCopy.definitionsTitleAscendantHint(), "", 20_000)));
  }

  private static void addTrackTitles(List<TitleDefinition> titles) {
    addTrackSet(
        titles,
        "shopkeeper",
        TitlesCopy.definitionsTrackShopkeeperName(),
        List.of(
            new TrackTier(
                1,
                TitlesCopy.definitionsTrackTierPeddlerName(),
                TitlesCopy.definitionsTrackTierPeddlerMini()),
            new TrackTier(
                3,
                TitlesCopy.definitionsTrackTierTraderName(),
                TitlesCopy.definitionsTrackTierTraderMini()),
            new TrackTier(
                5,
                TitlesCopy.definitionsTrackTierMagnateName(),
                TitlesCopy.definitionsTrackTierMagnateMini())));
    addTrackSet(
        titles,
        "mechanic",
        TitlesCopy.definitionsTrackMechanicName(),
        List.of(
            new TrackTier(
                1,
                TitlesCopy.definitionsTrackTierTinkerName(),
                TitlesCopy.definitionsTrackTierTinkerMini()),
            new TrackTier(
                3,
                TitlesCopy.definitionsTrackTierArtificerName(),
                TitlesCopy.definitionsTrackTierArtificerMini()),
            new TrackTier(
                5,
                TitlesCopy.definitionsTrackTierMachinistName(),
                TitlesCopy.definitionsTrackTierMachinistMini())));
    addTrackSet(
        titles,
        "spellcaster",
        TitlesCopy.definitionsTrackSpellcasterName(),
        List.of(
            new TrackTier(
                1,
                TitlesCopy.definitionsTrackTierInitiateName(),
                TitlesCopy.definitionsTrackTierInitiateMini()),
            new TrackTier(
                3,
                TitlesCopy.definitionsTrackTierMageName(),
                TitlesCopy.definitionsTrackTierMageMini()),
            new TrackTier(
                5,
                TitlesCopy.definitionsTrackTierArchmageName(),
                TitlesCopy.definitionsTrackTierArchmageMini())));
    addTrackSet(
        titles,
        "governor",
        TitlesCopy.definitionsTrackGovernorName(),
        List.of(
            new TrackTier(
                1,
                TitlesCopy.definitionsTrackTierStewardName(),
                TitlesCopy.definitionsTrackTierStewardMini()),
            new TrackTier(
                3,
                TitlesCopy.definitionsTrackTierMayorName(),
                TitlesCopy.definitionsTrackTierMayorMini()),
            new TrackTier(
                5,
                TitlesCopy.definitionsTrackTierHighGovernorName(),
                TitlesCopy.definitionsTrackTierHighGovernorMini())));
  }

  private static void addTrackSet(
      List<TitleDefinition> titles, String trackId, String trackName, List<TrackTier> tiers) {
    for (var tier : tiers) {
      titles.add(
          new TitleDefinition(
              trackId + "_" + tier.level(),
              tier.displayName(),
              tier.miniMessage(),
              new TitleMeta(
                  TitleSource.TRACK,
                  TitlesCopy.catalogTrackHint(trackName, tier.level()),
                  trackId,
                  tier.level())));
    }
  }

  private static void addPlaytimeTitles(List<TitleDefinition> titles) {
    titles.add(
        globalTitle(
            "traveler",
            TitlesCopy.definitionsTitleTravelerName(),
            TitlesCopy.definitionsTitleTravelerMini(),
            new TitleMeta(TitleSource.PLAYTIME, TitlesCopy.definitionsTitleTravelerHint(), "", 5)));
    titles.add(
        globalTitle(
            "settler",
            TitlesCopy.definitionsTitleSettlerName(),
            TitlesCopy.definitionsTitleSettlerMini(),
            new TitleMeta(TitleSource.PLAYTIME, TitlesCopy.definitionsTitleSettlerHint(), "", 25)));
    titles.add(
        globalTitle(
            "elder",
            TitlesCopy.definitionsTitleElderName(),
            TitlesCopy.definitionsTitleElderMini(),
            new TitleMeta(TitleSource.PLAYTIME, TitlesCopy.definitionsTitleElderHint(), "", 100)));
    titles.add(
        globalTitle(
            "timeless",
            TitlesCopy.definitionsTitleTimelessName(),
            TitlesCopy.definitionsTitleTimelessMini(),
            new TitleMeta(
                TitleSource.PLAYTIME, TitlesCopy.definitionsTitleTimelessHint(), "", 250)));
  }

  private static void addAdvancementTitles(List<TitleDefinition> titles) {
    titles.add(
        globalTitle(
            "trailblazer",
            TitlesCopy.definitionsTitleTrailblazerName(),
            TitlesCopy.definitionsTitleTrailblazerMini(),
            new TitleMeta(
                TitleSource.ADVANCEMENT, TitlesCopy.definitionsTitleTrailblazerHint(), "", 10)));
    titles.add(
        globalTitle(
            "completionist",
            TitlesCopy.definitionsTitleCompletionistName(),
            TitlesCopy.definitionsTitleCompletionistMini(),
            new TitleMeta(
                TitleSource.ADVANCEMENT, TitlesCopy.definitionsTitleCompletionistHint(), "", 50)));
    titles.add(
        globalTitle(
            "legend",
            TitlesCopy.definitionsTitleLegendName(),
            TitlesCopy.definitionsTitleLegendMini(),
            new TitleMeta(
                TitleSource.ADVANCEMENT, TitlesCopy.definitionsTitleLegendHint(), "", 100)));
  }

  private static void addQuestAndArenaTitles(List<TitleDefinition> titles) {
    titles.add(
        globalTitle(
            "adventurer",
            TitlesCopy.definitionsTitleAdventurerName(),
            TitlesCopy.definitionsTitleAdventurerMini(),
            new TitleMeta(TitleSource.QUEST, TitlesCopy.definitionsTitleAdventurerHint(), "", 5)));
    titles.add(
        globalTitle(
            "loremaster",
            TitlesCopy.definitionsTitleLoremasterName(),
            TitlesCopy.definitionsTitleLoremasterMini(),
            new TitleMeta(TitleSource.QUEST, TitlesCopy.definitionsTitleLoremasterHint(), "", 20)));
    titles.add(
        globalTitle(
            "questkeeper",
            TitlesCopy.definitionsTitleQuestkeeperName(),
            TitlesCopy.definitionsTitleQuestkeeperMini(),
            new TitleMeta(
                TitleSource.QUEST, TitlesCopy.definitionsTitleQuestkeeperHint(), "", 50)));
    titles.add(
        globalTitle(
            "gladiator",
            TitlesCopy.definitionsTitleGladiatorName(),
            TitlesCopy.definitionsTitleGladiatorMini(),
            new TitleMeta(TitleSource.ARENA, TitlesCopy.definitionsTitleGladiatorHint(), "", 10)));
    titles.add(
        globalTitle(
            "arena_veteran",
            TitlesCopy.definitionsTitleArenaVeteranName(),
            TitlesCopy.definitionsTitleArenaVeteranMini(),
            new TitleMeta(
                TitleSource.ARENA, TitlesCopy.definitionsTitleArenaVeteranHint(), "", 25)));
    titles.add(
        globalTitle(
            "arena_champion",
            TitlesCopy.definitionsTitleArenaChampionName(),
            TitlesCopy.definitionsTitleArenaChampionMini(),
            new TitleMeta(
                TitleSource.ARENA, TitlesCopy.definitionsTitleArenaChampionHint(), "", 50)));
  }

  private static void addPermissionTitles(List<TitleDefinition> titles) {
    titles.add(
        globalTitle(
            "staff",
            TitlesCopy.definitionsTitleStaffName(),
            TitlesCopy.definitionsTitleStaffMini(),
            new TitleMeta(
                TitleSource.PERMISSION,
                TitlesCopy.definitionsTitleStaffHint(),
                "thestorm.titles.staff",
                0)));
  }

  private static void addSkillTitles(List<TitleDefinition> titles) {
    var skills = skillEntries();
    var tiers = skillTiers();
    for (var skill : skills) {
      for (var tier : tiers) {
        String display = TitlesCopy.catalogSkillDisplay(tier.rankLabel(), skill.noun());
        titles.add(
            new TitleDefinition(
                skill.id() + "_" + tier.suffix(),
                display,
                tier.miniTemplate().formatted(display),
                new TitleMeta(
                    TitleSource.SKILL,
                    TitlesCopy.catalogSkillHint(skill.name(), tier.level()),
                    skill.id(),
                    tier.level())));
      }
    }
  }

  private static List<SkillEntry> skillEntries() {
    return List.of(
        new SkillEntry(
            "mining",
            TitlesCopy.definitionsSkillMiningName(),
            TitlesCopy.definitionsSkillMiningNoun()),
        new SkillEntry(
            "woodcutting",
            TitlesCopy.definitionsSkillWoodcuttingName(),
            TitlesCopy.definitionsSkillWoodcuttingNoun()),
        new SkillEntry(
            "excavation",
            TitlesCopy.definitionsSkillExcavationName(),
            TitlesCopy.definitionsSkillExcavationNoun()),
        new SkillEntry(
            "herbalism",
            TitlesCopy.definitionsSkillHerbalismName(),
            TitlesCopy.definitionsSkillHerbalismNoun()),
        new SkillEntry(
            "fishing",
            TitlesCopy.definitionsSkillFishingName(),
            TitlesCopy.definitionsSkillFishingNoun()),
        new SkillEntry(
            "swords",
            TitlesCopy.definitionsSkillSwordsName(),
            TitlesCopy.definitionsSkillSwordsNoun()),
        new SkillEntry(
            "axes", TitlesCopy.definitionsSkillAxesName(), TitlesCopy.definitionsSkillAxesNoun()),
        new SkillEntry(
            "archery",
            TitlesCopy.definitionsSkillArcheryName(),
            TitlesCopy.definitionsSkillArcheryNoun()),
        new SkillEntry(
            "unarmed",
            TitlesCopy.definitionsSkillUnarmedName(),
            TitlesCopy.definitionsSkillUnarmedNoun()),
        new SkillEntry(
            "taming",
            TitlesCopy.definitionsSkillTamingName(),
            TitlesCopy.definitionsSkillTamingNoun()),
        new SkillEntry(
            "repair",
            TitlesCopy.definitionsSkillRepairName(),
            TitlesCopy.definitionsSkillRepairNoun()),
        new SkillEntry(
            "alchemy",
            TitlesCopy.definitionsSkillAlchemyName(),
            TitlesCopy.definitionsSkillAlchemyNoun()),
        new SkillEntry(
            "smelting",
            TitlesCopy.definitionsSkillSmeltingName(),
            TitlesCopy.definitionsSkillSmeltingNoun()),
        new SkillEntry(
            "salvage",
            TitlesCopy.definitionsSkillSalvageName(),
            TitlesCopy.definitionsSkillSalvageNoun()),
        new SkillEntry(
            "cooking",
            TitlesCopy.definitionsSkillCookingName(),
            TitlesCopy.definitionsSkillCookingNoun()),
        new SkillEntry(
            "acrobatics",
            TitlesCopy.definitionsSkillAcrobaticsName(),
            TitlesCopy.definitionsSkillAcrobaticsNoun()),
        new SkillEntry(
            "arcana",
            TitlesCopy.definitionsSkillArcanaName(),
            TitlesCopy.definitionsSkillArcanaNoun()),
        new SkillEntry(
            "exploration",
            TitlesCopy.definitionsSkillExplorationName(),
            TitlesCopy.definitionsSkillExplorationNoun()),
        new SkillEntry(
            "seafaring",
            TitlesCopy.definitionsSkillSeafaringName(),
            TitlesCopy.definitionsSkillSeafaringNoun()),
        new SkillEntry(
            "trading",
            TitlesCopy.definitionsSkillTradingName(),
            TitlesCopy.definitionsSkillTradingNoun()));
  }

  private static List<SkillTierSpec> skillTiers() {
    return List.of(
        new SkillTierSpec(
            "apprentice", TitlesCopy.definitionsRankApprenticeLabel(), 100, "<green>%s</green>"),
        new SkillTierSpec(
            "journeyman", TitlesCopy.definitionsRankJourneymanLabel(), 250, "<aqua>%s</aqua>"),
        new SkillTierSpec(
            "expert",
            TitlesCopy.definitionsRankExpertLabel(),
            500,
            "<light_purple>%s</light_purple>"),
        new SkillTierSpec(
            "master", TitlesCopy.definitionsRankMasterLabel(), 750, "<gold>%s</gold>"),
        new SkillTierSpec(
            "grandmaster",
            TitlesCopy.definitionsRankGrandmasterLabel(),
            1000,
            "<gradient:#ffd700:#ff8c00>%s</gradient>"));
  }

  private static TitleDefinition globalTitle(
      String id, String displayName, String miniMessage, TitleMeta meta) {
    return new TitleDefinition(id, displayName, miniMessage, meta);
  }

  private record SkillEntry(String id, String name, String noun) {}

  private record SkillTierSpec(String suffix, String rankLabel, int level, String miniTemplate) {}

  private record TrackTier(int level, String displayName, String miniMessage) {}
}
