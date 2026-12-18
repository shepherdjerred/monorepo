package com.shepherdjerred.thestorm.snd.app;

import com.shepherdjerred.thestorm.snd.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.snd.domain.match.Combatant;
import com.shepherdjerred.thestorm.snd.domain.match.Phase;
import com.shepherdjerred.thestorm.snd.domain.match.SndMatch;
import java.util.Optional;

/**
 * When the players out of a match may start a new one: with the restart feature on, once the teams
 * are dealt and no human is left fighting, a fallen human member or a watcher stops the match and
 * everyone out of it joins the next lobby. Bots fighting on alone never keep humans waiting.
 */
public final class MatchRestart {

  /** Why a new match cannot be started now. */
  public enum Refusal {
    /** The restart feature is off. */
    DISABLED,
    /** No match is being fought: the lobby, the countdown, the end screen or the reset. */
    NOT_UNDER_WAY,
    /** A bots-only showcase plays on until it ends. */
    SHOWCASE,
    /** A human member is still alive. */
    HUMAN_FIGHTING,
    /** Only a fallen human member or a watcher may ask. */
    NOT_OUT,
  }

  /** Who is asking, as the match sees them. */
  public enum Requester {
    /** A human member of the match who has died. */
    FALLEN,
    /** A player watching who is not a member. */
    WATCHER,
    /** Anyone else: a living member, or someone outside the match. */
    OTHER,
  }

  private MatchRestart() {}

  /**
   * Whether the match offers a new start now, before asking who wants it: empty when it does.
   *
   * @param enabled whether the restart feature is on
   * @param showcase whether the match is a bots-only showcase
   * @param match the match
   */
  public static Optional<Refusal> offered(boolean enabled, boolean showcase, SndMatch match) {
    if (!enabled) {
      return Optional.of(Refusal.DISABLED);
    }
    if (!(match.phase() instanceof Phase.Live || match.phase() instanceof Phase.Freeze)) {
      return Optional.of(Refusal.NOT_UNDER_WAY);
    }
    if (showcase) {
      return Optional.of(Refusal.SHOWCASE);
    }
    if (match.members().stream().anyMatch(MatchRestart::fightingHuman)) {
      return Optional.of(Refusal.HUMAN_FIGHTING);
    }
    return Optional.empty();
  }

  /** Whether {@code requester} may start a new match now: empty when they may. */
  public static Optional<Refusal> check(
      boolean enabled, boolean showcase, SndMatch match, Requester requester) {
    return offered(enabled, showcase, match)
        .or(() -> requester == Requester.OTHER ? Optional.of(Refusal.NOT_OUT) : Optional.empty());
  }

  /** Who {@code player} is to the match: a fallen human member, a watcher, or neither. */
  public static Requester requester(SndMatch match, CombatantId.Human player, boolean watching) {
    var member = match.member(player);
    if (member.isPresent()) {
      return member.orElseThrow().alive() ? Requester.OTHER : Requester.FALLEN;
    }
    return watching ? Requester.WATCHER : Requester.OTHER;
  }

  private static boolean fightingHuman(Combatant member) {
    return !member.id().isBot() && member.alive();
  }
}
