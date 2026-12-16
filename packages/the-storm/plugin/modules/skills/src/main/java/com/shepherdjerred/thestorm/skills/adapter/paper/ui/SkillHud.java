package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel.Source;
import com.shepherdjerred.thestorm.skills.app.SkillProgress;
import com.shepherdjerred.thestorm.skills.domain.Experience;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import java.time.Duration;
import java.util.UUID;
import java.util.function.Function;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;

/** Renders skills' action bar cues and submits them to the shared HUD. */
public final class SkillHud {

  private final ActionBarChannel actionBars;
  private final Function<UUID, SkillPreferences> preferencesLookup;

  public SkillHud(ActionBarChannel actionBars, Function<UUID, SkillPreferences> preferencesLookup) {
    this.actionBars = actionBars;
    this.preferencesLookup = preferencesLookup;
  }

  /**
   * Shows an XP progress tick on the Action Bar unless suppressed by preference, switched-off
   * skills, or a priority cue.
   */
  public void showXpTick(Player player, Skill skill, int awardedXp, SkillProgress progress) {
    var id = player.getUniqueId();
    var prefs = preferencesLookup.apply(id);
    if (!prefs.actionBarXp() || !prefs.skillsEnabled()) {
      return;
    }
    int level = progress.level(skill);
    long xp = progress.experience().getOrDefault(skill, 0L);
    double fraction = Experience.progressFraction(xp);
    var color = SkillSay.categoryColor(skill.category());
    var bar = SkillSay.progressBarComponent(fraction, SkillSay.DEFAULT_BAR_WIDTH, color);
    var message =
        Component.text(SkillsCopy.hudXpTick(awardedXp, skill.displayName()), color)
            .append(Component.text(" • ", NamedTextColor.DARK_GRAY))
            .append(Component.text(SkillsCopy.hudLevelPrefix(level), NamedTextColor.WHITE))
            .append(bar);
    actionBars.show(player, Source.SKILL_XP, message);
  }

  /**
   * Shows a high-priority ability cue on the Action Bar that suppresses XP ticks for {@code hold}.
   */
  public void showAbilityCue(Player player, Component message, Duration hold) {
    actionBars.show(player, Source.ABILITY, message, hold);
  }

  public void clearXp(UUID playerId) {
    actionBars.clear(playerId, Source.SKILL_XP);
  }

  public void clear(UUID playerId) {
    clearXp(playerId);
    actionBars.clear(playerId, Source.ABILITY);
  }
}
