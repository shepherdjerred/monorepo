package com.shepherdjerred.thestorm.skills.domain;

import java.util.Locale;

/** The twenty permanent skills in the progression set. */
public enum Skill {
  MINING("Miner", SkillCategory.GATHERING, "Extract ores and rare stones from the depths."),
  WOODCUTTING("Lumberjack", SkillCategory.GATHERING, "Fell timber and harvest the forest."),
  EXCAVATION("Excavator", SkillCategory.GATHERING, "Dig earth and uncover buried treasures."),
  HERBALISM("Herbalist", SkillCategory.GATHERING, "Cultivate crops and gather wild flora."),
  FISHING("Angler", SkillCategory.GATHERING, "Reel in catches and sunken riches."),
  SWORDS("Swordsman", SkillCategory.COMBAT, "Strike swiftly with blade mastery."),
  AXES("Axeman", SkillCategory.COMBAT, "Deliver crushing blows that cleave armor."),
  ARCHERY("Archer", SkillCategory.COMBAT, "Loose precise volleys from afar."),
  UNARMED("Brawler", SkillCategory.COMBAT, "Fight bare-handed with raw momentum."),
  TAMING("Tamer", SkillCategory.COMBAT, "Bond with and command loyal companions."),
  REPAIR("Blacksmith", SkillCategory.CRAFT_UTILITY, "Restore worn gear and preserve enchantments."),
  ALCHEMY("Alchemist", SkillCategory.CRAFT_UTILITY, "Brew potent potions and elixirs."),
  SMELTING("Smelter", SkillCategory.CRAFT_UTILITY, "Refine raw ores with furnace efficiency."),
  SALVAGE(
      "Scrapper",
      SkillCategory.CRAFT_UTILITY,
      "Reclaim materials and arcane essence from worn gear."),
  COOKING("Chef", SkillCategory.CRAFT_UTILITY, "Prepare nourishing meals for the road."),
  ACROBATICS("Acrobat", SkillCategory.ADVENTURE_ARCANE, "Roll through falls and evade danger."),
  ARCANA("Arcanist", SkillCategory.ADVENTURE_ARCANE, "Channel enchantments and mystic energy."),
  EXPLORATION(
      "Wayfarer", SkillCategory.ADVENTURE_ARCANE, "Chart distant biomes and hidden structures."),
  SEAFARING(
      "Navigator", SkillCategory.ADVENTURE_ARCANE, "Sail open waters and brave ocean depths."),
  TRADING(
      "Merchant", SkillCategory.ADVENTURE_ARCANE, "Strike favorable bargains across settlements.");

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
