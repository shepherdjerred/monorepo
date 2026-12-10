package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.skills.app.SkillProgress;
import com.shepherdjerred.thestorm.skills.domain.Experience;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;

/** Action Bar HUD coordinator with priority expiry so XP ticks never overwrite ability cues. */
public final class SkillHud {

  private final InstantSource time;
  private final Function<UUID, SkillPreferences> preferencesLookup;
  private final Map<UUID, Instant> priorityUntil = new HashMap<>();

  public SkillHud(InstantSource time, Function<UUID, SkillPreferences> preferencesLookup) {
    this.time = time;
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
    var until = priorityUntil.get(id);
    if (until != null && time.instant().isBefore(until)) {
      return;
    }
    int level = progress.level(skill);
    long xp = progress.experience().getOrDefault(skill, 0L);
    double fraction = Experience.progressFraction(xp);
    var color = SkillSay.categoryColor(skill.category());
    var bar = SkillSay.progressBarComponent(fraction, SkillSay.DEFAULT_BAR_WIDTH, color);
    var message =
        Component.text("+" + awardedXp + " " + skill.displayName() + " XP", color)
            .append(Component.text(" • ", NamedTextColor.DARK_GRAY))
            .append(Component.text("Lv " + level + " ", NamedTextColor.WHITE))
            .append(bar);
    player.sendActionBar(message);
  }

  /**
   * Shows a high-priority ability cue on the Action Bar that suppresses XP ticks for {@code hold}.
   */
  public void showAbilityCue(Player player, Component message, Duration hold) {
    priorityUntil.put(player.getUniqueId(), time.instant().plus(hold));
    player.sendActionBar(message);
  }

  public void clear(UUID playerId) {
    priorityUntil.remove(playerId);
  }
}
