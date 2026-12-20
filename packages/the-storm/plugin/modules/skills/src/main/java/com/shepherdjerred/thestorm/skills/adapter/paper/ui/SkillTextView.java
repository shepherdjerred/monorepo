package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.skills.app.SkillProgress;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillCategory;
import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;

/** Presents the compact text view of a player's skill progress. */
public final class SkillTextView {
  private SkillTextView() {}

  public static void sendOverview(Player player, SkillProgress progress) {
    player.sendMessage(SkillSay.compactOverviewLine(progress, 0));
    for (var category : SkillCategory.values()) {
      var line =
          Component.text(
              SkillsCopy.commandTextCategoryHeader(category.displayName()),
              SkillSay.categoryColor(category));
      boolean first = true;
      for (var skill : Skill.values()) {
        if (skill.category() != category) {
          continue;
        }
        if (!first) {
          line = line.append(Component.text(" • ", NamedTextColor.DARK_GRAY));
        }
        first = false;
        line =
            line.append(
                    Component.text(
                        SkillsCopy.commandTextSkillEntry(skill.displayName()), NamedTextColor.GRAY))
                .append(Component.text(progress.level(skill), NamedTextColor.WHITE));
      }
      player.sendMessage(line);
    }
  }
}
