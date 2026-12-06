package com.shepherdjerred.thestorm.skills.adapter.integrations;

import com.shepherdjerred.thestorm.quests.app.QuestHooks;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.app.SkillLevelUp;
import com.shepherdjerred.thestorm.skills.app.SkillSignals;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import java.util.Arrays;
import java.util.Locale;
import java.util.Optional;
import org.bukkit.entity.Player;

/**
 * Connects skills and quests: forwards saved skill level-ups to {@link QuestHooks#progress} and
 * handles {@code custom skill_xp <skill>:<amount>} quest reward actions.
 */
public final class QuestSkillBridge {

  static final String SKILL_XP_ACTION = "skill_xp";
  static final String SKILL_LEVEL_PREFIX = "skill_level_";

  private final SkillRuntime runtime;
  private final QuestHooks questHooks;

  public QuestSkillBridge(SkillRuntime runtime, SkillSignals signals, QuestHooks questHooks) {
    this.runtime = runtime;
    this.questHooks = questHooks;
    signals.subscribe(this::onLevelUp);
    questHooks.onAction(SKILL_XP_ACTION, this::onSkillXpAction);
  }

  private void onLevelUp(SkillLevelUp levelUp) {
    var player = runtime.context().plugin().getServer().getPlayer(levelUp.player());
    if (player == null) {
      return;
    }
    int delta = levelUp.to() - levelUp.from();
    if (delta > 0) {
      questHooks.progress(player, SKILL_LEVEL_PREFIX + levelUp.skillId(), delta);
    }
  }

  private void onSkillXpAction(Player player, String argument) {
    var parsed = parseSkillXp(argument);
    if (parsed.isEmpty()) {
      runtime.context().logger().warn("Ignoring invalid quest skill_xp argument '{}'", argument);
      return;
    }
    var reward = parsed.orElseThrow();
    runtime.award(
        player,
        reward.skill(),
        reward.amount(),
        SkillRuntime.XpContext.of(reward.skill(), "quest"));
  }

  private record SkillXpAward(Skill skill, int amount) {}

  private static Optional<SkillXpAward> parseSkillXp(String argument) {
    int colon = argument.indexOf(':');
    if (colon <= 0 || colon >= argument.length() - 1) {
      return Optional.empty();
    }
    var skillKey = argument.substring(0, colon).trim().toLowerCase(Locale.ROOT);
    var amountText = argument.substring(colon + 1).trim();
    var skill = Arrays.stream(Skill.values()).filter(s -> s.id().equals(skillKey)).findFirst();
    if (skill.isEmpty()) {
      return Optional.empty();
    }
    int amount;
    try {
      amount = Integer.parseInt(amountText);
    } catch (NumberFormatException ignored) {
      return Optional.empty();
    }
    return amount > 0
        ? Optional.of(new SkillXpAward(skill.orElseThrow(), amount))
        : Optional.empty();
  }
}
