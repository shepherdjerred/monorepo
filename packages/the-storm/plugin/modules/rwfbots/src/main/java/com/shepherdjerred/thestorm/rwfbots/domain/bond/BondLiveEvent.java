package com.shepherdjerred.thestorm.rwfbots.domain.bond;

import java.util.Optional;
import java.util.UUID;

/** Live in-match bonding events emitted by {@link BondTracker} for feedback, perks and chat. */
public sealed interface BondLiveEvent {

  /**
   * An allied human-bot pair reached a sustained stand threshold (4, 7, or 10 enemies defeated).
   *
   * @param human the human player
   * @param bot the bot combatant
   * @param personalityId the bot's personality id
   * @param enemyCount enemies defeated during the active stand
   * @param mapId the current map id
   */
  record StandMilestone(UUID human, UUID bot, String personalityId, int enemyCount, String mapId)
      implements BondLiveEvent {}

  /**
   * One partner defeated an enemy who had just injured the other while low on health.
   *
   * @param saver who made the saving kill
   * @param saved who was rescued
   * @param human the human player of the pair
   * @param bot the bot combatant of the pair
   * @param personalityId the bot's personality id
   * @param botSavedHuman true when the bot saved the human, false when the human saved the bot
   * @param attacker the enemy eliminated by the saver
   * @param remainingHp remaining health of the rescued partner
   * @param bondLevel the pair's current bond level
   */
  record ClutchSave(
      UUID saver,
      UUID saved,
      UUID human,
      UUID bot,
      String personalityId,
      boolean botSavedHuman,
      UUID attacker,
      double remainingHp,
      BondLevel bondLevel)
      implements BondLiveEvent {}

  /**
   * An allied pair scored a shared kill within proximity at a rank with shared-kill bursts.
   *
   * @param human the human player
   * @param bot the bot combatant
   * @param personalityId the bot's personality id
   * @param victim the enemy defeated
   * @param bondLevel the pair's current bond level
   */
  record SharedKill(UUID human, UUID bot, String personalityId, UUID victim, BondLevel bondLevel)
      implements BondLiveEvent {}

  /**
   * An allied human-bot pair completed a bomb plant or defuse together.
   *
   * @param human the human player
   * @param bot the bot combatant
   * @param personalityId the bot's personality id
   * @param bombId the bomb identifier
   * @param armed true for a plant, false for a defuse
   * @param nuke whether the objective was a nuke
   */
  record CoObjective(
      UUID human, UUID bot, String personalityId, String bombId, boolean armed, boolean nuke)
      implements BondLiveEvent {}

  /**
   * A bonded human and bot on opposite teams killed one another.
   *
   * @param killer who scored the kill
   * @param victim who died
   * @param human the human player
   * @param bot the bot combatant
   * @param personalityId the bot's personality id
   * @param botKilledHuman true when the bot killed the human
   * @param bondLevel the pair's current bond level
   * @param memory the rival duel memory candidate formed, if any
   */
  record RivalKill(
      UUID killer,
      UUID victim,
      UUID human,
      UUID bot,
      String personalityId,
      boolean botKilledHuman,
      BondLevel bondLevel,
      Optional<BondMemory> memory)
      implements BondLiveEvent {}

  /**
   * A bonded pair entered or left their mutual proximity aura.
   *
   * @param human the human player
   * @param bot the bot combatant
   * @param personalityId the bot's personality id
   * @param level the pair's bond level
   * @param entered true when entering proximity, false when leaving or ending on death
   */
  record AuraChanged(UUID human, UUID bot, String personalityId, BondLevel level, boolean entered)
      implements BondLiveEvent {}
}
