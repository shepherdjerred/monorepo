package com.shepherdjerred.thestorm.skills.domain;

import java.util.Locale;

/** The twenty permanent skills in the progression set. */
public enum Skill {
  MINING(SkillsCopy.skillMiningTitle(), SkillCategory.GATHERING, SkillsCopy.skillMiningSummary()),
  WOODCUTTING(
      SkillsCopy.skillWoodcuttingTitle(),
      SkillCategory.GATHERING,
      SkillsCopy.skillWoodcuttingSummary()),
  EXCAVATION(
      SkillsCopy.skillExcavationTitle(),
      SkillCategory.GATHERING,
      SkillsCopy.skillExcavationSummary()),
  HERBALISM(
      SkillsCopy.skillHerbalismTitle(),
      SkillCategory.GATHERING,
      SkillsCopy.skillHerbalismSummary()),
  FISHING(
      SkillsCopy.skillFishingTitle(), SkillCategory.GATHERING, SkillsCopy.skillFishingSummary()),
  SWORDS(SkillsCopy.skillSwordsTitle(), SkillCategory.COMBAT, SkillsCopy.skillSwordsSummary()),
  AXES(SkillsCopy.skillAxesTitle(), SkillCategory.COMBAT, SkillsCopy.skillAxesSummary()),
  ARCHERY(SkillsCopy.skillArcheryTitle(), SkillCategory.COMBAT, SkillsCopy.skillArcherySummary()),
  UNARMED(SkillsCopy.skillUnarmedTitle(), SkillCategory.COMBAT, SkillsCopy.skillUnarmedSummary()),
  TAMING(SkillsCopy.skillTamingTitle(), SkillCategory.COMBAT, SkillsCopy.skillTamingSummary()),
  REPAIR(
      SkillsCopy.skillRepairTitle(), SkillCategory.CRAFT_UTILITY, SkillsCopy.skillRepairSummary()),
  ALCHEMY(
      SkillsCopy.skillAlchemyTitle(),
      SkillCategory.CRAFT_UTILITY,
      SkillsCopy.skillAlchemySummary()),
  SMELTING(
      SkillsCopy.skillSmeltingTitle(),
      SkillCategory.CRAFT_UTILITY,
      SkillsCopy.skillSmeltingSummary()),
  SALVAGE(
      SkillsCopy.skillSalvageTitle(),
      SkillCategory.CRAFT_UTILITY,
      SkillsCopy.skillSalvageSummary()),
  COOKING(
      SkillsCopy.skillCookingTitle(),
      SkillCategory.CRAFT_UTILITY,
      SkillsCopy.skillCookingSummary()),
  ACROBATICS(
      SkillsCopy.skillAcrobaticsTitle(),
      SkillCategory.ADVENTURE_ARCANE,
      SkillsCopy.skillAcrobaticsSummary()),
  ARCANA(
      SkillsCopy.skillArcanaTitle(),
      SkillCategory.ADVENTURE_ARCANE,
      SkillsCopy.skillArcanaSummary()),
  EXPLORATION(
      SkillsCopy.skillExplorationTitle(),
      SkillCategory.ADVENTURE_ARCANE,
      SkillsCopy.skillExplorationSummary()),
  SEAFARING(
      SkillsCopy.skillSeafaringTitle(),
      SkillCategory.ADVENTURE_ARCANE,
      SkillsCopy.skillSeafaringSummary()),
  TRADING(
      SkillsCopy.skillTradingTitle(),
      SkillCategory.ADVENTURE_ARCANE,
      SkillsCopy.skillTradingSummary());

  private final String titleNoun;
  private final SkillCategory category;
  private final String summary;

  Skill(String titleNoun, SkillCategory category, String summary) {
    this.titleNoun = titleNoun;
    this.category = category;
    this.summary = summary;
  }

  public String id() {
    return name().toLowerCase(Locale.ROOT);
  }

  public String displayName() {
    var lower = id();
    return Character.toUpperCase(lower.charAt(0)) + lower.substring(1);
  }

  public String titleNoun() {
    return titleNoun;
  }

  public SkillCategory category() {
    return category;
  }

  public String summary() {
    return summary;
  }
}
