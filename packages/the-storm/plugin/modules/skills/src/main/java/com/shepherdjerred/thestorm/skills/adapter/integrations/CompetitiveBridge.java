package com.shepherdjerred.thestorm.skills.adapter.integrations;

import com.shepherdjerred.thestorm.arena.app.ArenaEvents;
import com.shepherdjerred.thestorm.arena.app.ArenaNotification;
import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.rwf.app.RwfCareers;
import com.shepherdjerred.thestorm.rwf.app.store.MatchStats;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillCategory;
import java.util.Optional;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/**
 * Integrates skills with competitive modes:
 *
 * <ul>
 *   <li>Mob Arena: allows combat and acrobatics perks, active abilities, and {@code
 *       thestorm:arena_entity} combat XP (throttled by {@code arenaXpMultiplier}) ONLY while a
 *       player is in an active arena, plus modest wave-clear and victory bonuses.
 *   <li>Search &amp; Destroy ({@code rwf}): keeps sealed match worlds strictly excluded from
 *       in-match perks and awards only a modest post-match survival XP trickle on {@link
 *       RwfCareers.Settled}.
 * </ul>
 */
public final class CompetitiveBridge {

  static final int WAVE_CLEAR_COMBAT_XP = 40;
  static final int WAVE_CLEAR_ACROBATICS_XP = 24;
  static final int VICTORY_COMBAT_XP = 50;
  static final int VICTORY_ACROBATICS_XP = 30;
  static final int RWF_PARTICIPATION_XP = 15;
  static final int RWF_WIN_BONUS_XP = 10;

  /** Optional competitive ports discovered from {@code context.services()}. */
  public record Ports(
      Optional<ArenaPresence> arenaPresence,
      Optional<ArenaEvents> arenaEvents,
      Optional<RwfCareers> rwfCareers) {}

  private final SkillRuntime runtime;

  public CompetitiveBridge(SkillRuntime runtime, Ports ports) {
    this.runtime = runtime;
    ports.arenaPresence().ifPresent(this::wireArenaPresence);
    ports.arenaEvents().ifPresent(events -> events.subscribe(this::onArenaNotification));
    ports.rwfCareers().ifPresent(careers -> careers.subscribe(this::onRwfSettled));
  }

  private void wireArenaPresence(ArenaPresence presence) {
    runtime.setArenaParticipant(playerId -> presence.arenaOf(playerId).isPresent());
    runtime.addActivityGuard((player, xpContext) ->
        presence.arenaOf(player.getUniqueId()).isEmpty() || isArenaAllowedSkill(xpContext.skill()));
  }

  private void onArenaNotification(ArenaNotification notification) {
    for (var milestone : notification.milestones()) {
      if ("WAVE_CLEARED".equals(milestone.kind())) {
        awardArenaMilestone(
            milestone, WAVE_CLEAR_COMBAT_XP, WAVE_CLEAR_ACROBATICS_XP, "arena_wave");
      } else if ("VICTORY".equals(milestone.kind())) {
        awardArenaMilestone(milestone, VICTORY_COMBAT_XP, VICTORY_ACROBATICS_XP, "arena_victory");
      }
    }
  }

  private void awardArenaMilestone(
      ArenaNotification.Milestone milestone, int combatXp, int acrobaticsXp, String source) {
    var server = runtime.context().plugin().getServer();
    for (var fighterId : milestone.fighters()) {
      var player = server.getPlayer(fighterId);
      if (player == null) {
        continue;
      }
      var combatSkill = activeCombatSkill(player);
      runtime.award(player, combatSkill, combatXp, SkillRuntime.XpContext.of(combatSkill, source));
      runtime.award(
          player,
          Skill.ACROBATICS,
          acrobaticsXp,
          SkillRuntime.XpContext.of(Skill.ACROBATICS, source));
    }
  }

  private void onRwfSettled(RwfCareers.Settled settled) {
    for (var line : settled.players()) {
      if (line.afk() || line.result() == MatchStats.Result.NONE) {
        continue;
      }
      int xp =
          RWF_PARTICIPATION_XP + (line.result() == MatchStats.Result.WIN ? RWF_WIN_BONUS_XP : 0);
      runtime.awardUnfiltered(line.player(), line.name(), Skill.ACROBATICS, xp);
    }
  }

  private static boolean isArenaAllowedSkill(Skill skill) {
    return skill.category() == SkillCategory.COMBAT || skill == Skill.ACROBATICS;
  }

  private static Skill activeCombatSkill(Player player) {
    var type = player.getInventory().getItemInMainHand().getType();
    if (type.name().endsWith("_SWORD")) {
      return Skill.SWORDS;
    }
    if (type.name().endsWith("_AXE")) {
      return Skill.AXES;
    }
    if (type == Material.BOW || type == Material.CROSSBOW) {
      return Skill.ARCHERY;
    }
    return Skill.UNARMED;
  }
}
