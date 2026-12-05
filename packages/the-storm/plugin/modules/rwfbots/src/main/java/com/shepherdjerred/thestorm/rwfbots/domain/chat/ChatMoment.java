package com.shepherdjerred.thestorm.rwfbots.domain.chat;

import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondLevel;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondMemory;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** Something in the lobby or a live match a bot might react to in chat. */
public sealed interface ChatMoment {

  /** The match went live: bots may greet. */
  record Started() implements ChatMoment {}

  /**
   * A combatant died: the killer may brag, the victim may react.
   *
   * @param victim who died
   * @param killer who killed them, when a combatant did (not a bomb, poison or a fall)
   */
  record Died(UUID victim, Optional<UUID> killer) implements ChatMoment {}

  /**
   * A bomb finished arming; every armer is a candidate.
   *
   * @param planter one of the combatants who armed it
   * @param bomb the bomb as players read it, such as {@code Blue Team's bomb} or {@code the nuke}
   * @param nuke whether it is a nuke
   */
  record Planted(UUID planter, String bomb, boolean nuke) implements ChatMoment {}

  /**
   * An armed bomb was defused.
   *
   * @param defuser one of the combatants who defused it
   * @param bomb the bomb as players read it
   */
  record Defused(UUID defuser, String bomb) implements ChatMoment {}

  /**
   * The match ended.
   *
   * @param winner the winning team's display name; empty for a draw
   */
  record Ended(Optional<String> winner) implements ChatMoment {}

  /**
   * Nothing happened for a while: a chance for an idle taunt when one is due, or before the match a
   * little lobby small talk.
   */
  record Idle() implements ChatMoment {}

  /**
   * A bot walked into the lobby: it may say hello.
   *
   * @param bot the bot
   */
  record Arrived(UUID bot) implements ChatMoment {}

  /**
   * A human said something in Global or Team chat: a directly mentioned bot or one matching the
   * line's intent may answer.
   *
   * @param human who spoke
   * @param text what they said, as plain text
   * @param teamChannel whether the human spoke in Team chat rather than Global
   * @param bondedBots live bot UUIDs bonded with {@code human}
   */
  record HumanSaid(UUID human, String text, boolean teamChannel, Set<UUID> bondedBots)
      implements ChatMoment {

    public HumanSaid {
      bondedBots = Set.copyOf(bondedBots);
    }

    /** A human line in Global chat with no bonded-bot hints. */
    public HumanSaid(UUID human, String text) {
      this(human, text, false, Set.of());
    }
  }

  /** The countdown is nearly over: one bot may say something about it. */
  record CountdownCall() implements ChatMoment {}

  /**
   * A bonded bot recognises {@code human} in the lobby or at match start.
   *
   * @param bot the bonded bot
   * @param human the bonded human
   * @param sameTeam whether they are on the same team (or together in the lobby)
   * @param mapName current or remembered map id
   * @param level current bond level of the pair
   * @param memory optional top shared memory to call back to
   */
  record BondReunion(
      UUID bot,
      UUID human,
      boolean sameTeam,
      String mapName,
      BondLevel level,
      Optional<BondMemory> memory)
      implements ChatMoment {}

  /**
   * A bond gameplay or progression moment between {@code bot} and {@code human}.
   *
   * @param bot the bonded bot
   * @param human the bonded human
   * @param kind which bond moment occurred
   * @param count numeric magnitude (e.g. enemies held off)
   * @param mapName map id where it happened
   * @param level current bond level of the pair
   * @param memory optional associated memory
   */
  record BondEvent(
      UUID bot,
      UUID human,
      BondLines.Kind kind,
      int count,
      String mapName,
      BondLevel level,
      Optional<BondMemory> memory)
      implements ChatMoment {}

  /**
   * {@code saver} rescued {@code saved} from a lethal fight: if {@code saved} is a bot it thanks
   * {@code saver} in Team chat.
   */
  record TeammateSaved(UUID saver, UUID saved) implements ChatMoment {}

  /**
   * {@code killer} reached a notable consecutive kill streak: a living teammate bot hypes them.
   *
   * @param killer who achieved the streak
   * @param streak consecutive kills without dying
   */
  record MultiKill(UUID killer, int streak) implements ChatMoment {}

  /**
   * An armed bomb threatening {@code team} is running low on time.
   *
   * @param team defending team display name (or raw team id)
   * @param bomb bomb display name, such as {@code Red Team's bomb} or {@code the nuke}
   * @param secondsLeft seconds remaining on the fuse
   */
  record FuseUrgent(String team, String bomb, int secondsLeft) implements ChatMoment {}
}
