package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime.ActivityGuard;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime.XpContext;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime.XpMultiplier;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.bukkit.entity.Player;

/** Separates live eligibility checks from already-settled game awards. */
final class SkillAwards {
  private final SkillRuntime runtime;
  private final List<XpMultiplier> xpMultipliers = new ArrayList<>();
  private final List<ActivityGuard> activityGuards = new ArrayList<>();

  SkillAwards(SkillRuntime runtime) {
    this.runtime = runtime;
  }

  void addXpMultiplier(XpMultiplier multiplier) {
    xpMultipliers.add(multiplier);
  }

  void addActivityGuard(ActivityGuard guard) {
    activityGuards.add(guard);
  }

  /** Awards skill XP after survival, sealed-world, activity-guard, and multiplier checks. */
  void award(Player player, Skill skill, int baseXp, XpContext xpContext) {
    boolean arenaSkill =
        skill.category() == com.shepherdjerred.thestorm.skills.domain.SkillCategory.COMBAT
            || skill == Skill.ACROBATICS;
    if (baseXp <= 0 || !(arenaSkill ? runtime.combatEligible(player) : runtime.survival(player))) {
      return;
    }
    awardChecked(player, skill, baseXp, xpContext);
  }

  /** The game emits milestones from the pre-transition roster after victory removes fighters. */
  void awardArenaMilestone(Player player, Skill skill, int xp, String source) {
    if (skill.category() != com.shepherdjerred.thestorm.skills.domain.SkillCategory.COMBAT
        && skill != Skill.ACROBATICS) throw new IllegalArgumentException("Not an arena skill");
    awardChecked(player, skill, xp, XpContext.of(skill, source));
  }

  private void awardChecked(Player player, Skill skill, int baseXp, XpContext xpContext) {
    for (var guard : activityGuards) {
      if (!guard.allows(player, xpContext)) {
        return;
      }
    }
    int finalXp = scaledXp(player, baseXp, xpContext);
    if (finalXp <= 0) {
      return;
    }
    var id = player.getUniqueId();
    awardUnfiltered(id, player.getName(), skill, finalXp);
  }

  /**
   * Awards skill XP directly without world-sealing or multiplier filters (used for post-match
   * settled rewards such as Search &amp; Destroy).
   */
  void awardUnfiltered(UUID playerId, String playerName, Skill skill, int xp) {
    if (xp <= 0) {
      return;
    }
    var _ =
        runtime
            .levels()
            .award(playerId, playerName, skill, xp)
            .whenCompleteAsync(
                (progress, failure) -> {
                  if (failure != null || progress == null) {
                    runtime
                        .context()
                        .logger()
                        .error("Could not award {} experience to {}", skill, playerId, failure);
                    return;
                  }
                  var online = runtime.context().plugin().getServer().getPlayer(playerId);
                  if (online != null) {
                    runtime.applyAwardProgress(online, skill, xp, progress);
                  }
                },
                runtime.context().scheduler().mainThread());
  }

  private int scaledXp(Player player, int baseXp, XpContext xpContext) {
    double factor = 1.0;
    for (var multiplier : xpMultipliers) {
      factor *= Math.max(0.0, multiplier.multiplier(player, xpContext));
    }
    return (int) Math.round(baseXp * factor);
  }
}
