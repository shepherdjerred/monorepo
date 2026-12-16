package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.skills.app.SkillProgress;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillCategory;
import com.shepherdjerred.thestorm.skills.domain.SkillTier;
import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import java.util.Map;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;

/** HouseStyle chat formatting, Unicode progress bars, category/tier colors, and skill icons. */
public final class SkillSay {

  public static final String LABEL = SkillsCopy.label();
  public static final int DEFAULT_BAR_WIDTH = 10;

  private static final TextColor GATHERING_COLOR = TextColor.color(0x55FF55);
  private static final TextColor COMBAT_COLOR = TextColor.color(0xFF5555);
  private static final TextColor CRAFT_COLOR = TextColor.color(0xFFAA00);
  private static final TextColor ARCANE_COLOR = TextColor.color(0xAA55FF);

  private SkillSay() {}

  public static Component info(Component body) {
    return HouseStyle.info(LABEL, body);
  }

  public static Component info(String text) {
    return HouseStyle.info(LABEL, Component.text(text));
  }

  public static Component success(Component body) {
    return HouseStyle.success(LABEL, body);
  }

  public static Component success(String text) {
    return HouseStyle.success(LABEL, Component.text(text));
  }

  public static Component levelUp(Skill skill, int level) {
    return success(SkillsCopy.gameplayLevelUp(skill.displayName(), level));
  }

  public static Component error(String text) {
    return HouseStyle.error(LABEL, Component.text(text));
  }

  /** Renders a Unicode progress bar such as {@code [████████░░] 82%}. */
  public static String progressBar(double fraction, int width) {
    double clamped = Math.clamp(fraction, 0.0, 1.0);
    int safeWidth = Math.max(1, width);
    int filled = (int) Math.round(clamped * safeWidth);
    int percent = (int) Math.round(clamped * 100.0);
    return "[" + "█".repeat(filled) + "░".repeat(safeWidth - filled) + "] " + percent + "%";
  }

  /** Colored Adventure component for a Unicode progress bar. */
  public static Component progressBarComponent(double fraction, int width, TextColor fillColor) {
    double clamped = Math.clamp(fraction, 0.0, 1.0);
    int safeWidth = Math.max(1, width);
    int filled = (int) Math.round(clamped * safeWidth);
    int percent = (int) Math.round(clamped * 100.0);
    return Component.text("[", NamedTextColor.DARK_GRAY)
        .append(Component.text("█".repeat(filled), fillColor))
        .append(Component.text("░".repeat(safeWidth - filled), NamedTextColor.DARK_GRAY))
        .append(Component.text("] ", NamedTextColor.DARK_GRAY))
        .append(Component.text(percent + "%", NamedTextColor.WHITE));
  }

  public static TextColor categoryColor(SkillCategory category) {
    return switch (category) {
      case GATHERING -> GATHERING_COLOR;
      case COMBAT -> COMBAT_COLOR;
      case CRAFT_UTILITY -> CRAFT_COLOR;
      case ADVENTURE_ARCANE -> ARCANE_COLOR;
    };
  }

  public static TextColor tierColor(SkillTier tier) {
    var parsed = TextColor.fromHexString(tier.hexColor());
    return parsed == null ? NamedTextColor.GRAY : parsed;
  }

  public static Material categoryIcon(SkillCategory category) {
    return switch (category) {
      case GATHERING -> Material.LIME_BANNER;
      case COMBAT -> Material.RED_BANNER;
      case CRAFT_UTILITY -> Material.ORANGE_BANNER;
      case ADVENTURE_ARCANE -> Material.PURPLE_BANNER;
    };
  }

  private static final Map<Skill, Material> SKILL_ICONS =
      Map.ofEntries(
          Map.entry(Skill.MINING, Material.DIAMOND_PICKAXE),
          Map.entry(Skill.WOODCUTTING, Material.IRON_AXE),
          Map.entry(Skill.EXCAVATION, Material.DIAMOND_SHOVEL),
          Map.entry(Skill.HERBALISM, Material.GOLDEN_HOE),
          Map.entry(Skill.FISHING, Material.FISHING_ROD),
          Map.entry(Skill.SWORDS, Material.DIAMOND_SWORD),
          Map.entry(Skill.AXES, Material.NETHERITE_AXE),
          Map.entry(Skill.ARCHERY, Material.BOW),
          Map.entry(Skill.UNARMED, Material.BLAZE_POWDER),
          Map.entry(Skill.TAMING, Material.BONE),
          Map.entry(Skill.REPAIR, Material.ANVIL),
          Map.entry(Skill.ALCHEMY, Material.BREWING_STAND),
          Map.entry(Skill.SMELTING, Material.BLAST_FURNACE),
          Map.entry(Skill.SALVAGE, Material.GOLD_BLOCK),
          Map.entry(Skill.COOKING, Material.SMOKER),
          Map.entry(Skill.ACROBATICS, Material.FEATHER),
          Map.entry(Skill.ARCANA, Material.ENCHANTED_BOOK),
          Map.entry(Skill.EXPLORATION, Material.COMPASS),
          Map.entry(Skill.SEAFARING, Material.TRIDENT),
          Map.entry(Skill.TRADING, Material.EMERALD));

  public static Material skillIcon(Skill skill) {
    return SKILL_ICONS.getOrDefault(skill, Material.BOOK);
  }

  /** Creates a clickable chat button with hover text. */
  public static Component button(String label, String command, String hover, TextColor color) {
    return Component.text("[" + label + "]", color)
        .decoration(TextDecoration.BOLD, true)
        .clickEvent(ClickEvent.runCommand(command))
        .hoverEvent(HoverEvent.showText(Component.text(hover, NamedTextColor.GRAY)));
  }

  public static Component openMenuButton() {
    return button(
        SkillsCopy.sayOpenMenuLabel(),
        "/skills menu",
        SkillsCopy.sayOpenMenuHover(),
        HouseStyle.BRAND);
  }

  public static Component claimGiftButton() {
    return button(
        SkillsCopy.sayClaimGiftLabel(),
        "/skills gifts",
        SkillsCopy.sayClaimGiftHover(),
        NamedTextColor.GOLD);
  }

  public static Component settingsButton() {
    return button(
        SkillsCopy.saySettingsLabel(),
        "/skills settings",
        SkillsCopy.saySettingsHover(),
        NamedTextColor.AQUA);
  }

  /** One-time hint shown with a player's first skill chat notification. */
  public static Component quietHint() {
    return info(
        Component.text(SkillsCopy.sayQuietHintPrefix(), NamedTextColor.GRAY)
            .append(
                Component.text("/skills settings", NamedTextColor.AQUA)
                    .clickEvent(ClickEvent.runCommand("/skills settings"))
                    .hoverEvent(
                        HoverEvent.showText(
                            Component.text(SkillsCopy.sayQuietHintHover(), NamedTextColor.GRAY)))));
  }

  /**
   * Compact chat summary sent alongside GUI open so chat-only clients and tests see power level.
   */
  public static Component compactOverviewLine(SkillProgress progress, int unclaimedGifts) {
    var body =
        Component.text(SkillsCopy.sayOverviewPowerPrefix(), NamedTextColor.GRAY)
            .append(Component.text(progress.powerLevel(), NamedTextColor.GOLD))
            .append(Component.text("  "))
            .append(openMenuButton())
            .append(Component.text(" "))
            .append(settingsButton());
    if (unclaimedGifts > 0) {
      body =
          body.append(Component.text(" "))
              .append(
                  button(
                      SkillsCopy.sayOverviewGiftsLabel(unclaimedGifts),
                      "/skills gifts",
                      SkillsCopy.sayOverviewGiftsHover(),
                      NamedTextColor.GOLD));
    }
    return info(body);
  }
}
