package com.shepherdjerred.thestorm.arena.domain.game;

import com.shepherdjerred.thestorm.arena.domain.wave.BossOrder;
import com.shepherdjerred.thestorm.arena.domain.wave.SpawnUnit;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/** What the server must do after a game changes. The Paper adapter carries these out in order. */
public sealed interface GameEffect {

  /**
   * Take a snapshot of the player and empty them in the same tick, keeping the snapshot in memory,
   * then store it; answer with {@link GameEvent.SnapshotStored}, or restore them from memory and
   * answer {@link GameEvent.SnapshotFailed}. Until then the player is frozen: nothing they do can
   * add to or take from what the snapshot will give back.
   *
   * @param player the player
   */
  record CaptureSnapshot(UUID player) implements GameEffect {}

  /**
   * Delete a stored snapshot without restoring it: the player left while it was being written and
   * was already restored from memory.
   *
   * @param player the player
   */
  record ForgetSnapshot(UUID player) implements GameEffect {}

  /**
   * Clear the player and send them to the lobby.
   *
   * @param player the player
   */
  record EnterLobby(UUID player) implements GameEffect {}

  /**
   * Clear the player, make them a spectator and send them to the spectator point.
   *
   * @param player the player
   */
  record EnterSpectator(UUID player) implements GameEffect {}

  /**
   * Replace the player's inventory and effects with the class's kit.
   *
   * @param player the player
   * @param kit the class id
   */
  record Equip(UUID player, String kit) implements GameEffect {}

  /**
   * Refill consumables, repair equipment and advance the player's class gear for this wave.
   *
   * @param player the player
   * @param kit the class id
   * @param wave the upcoming wave
   */
  record Upgrade(UUID player, String kit, int wave) implements GameEffect {}

  /** Top up the shared caches without discarding items players left there. */
  record RestockChests() implements GameEffect {}

  /**
   * Award a boss Heart Container (+1 max heart, full heal and +1 reroll token) for this run.
   *
   * @param player the fighter
   * @param wave the boss wave cleared
   */
  record GrantHeartContainer(UUID player, int wave) implements GameEffect {}

  /**
   * Drop a combat-safe Care Package draft for a fighter at a 5-wave checkpoint.
   *
   * @param player the fighter
   * @param wave the wave cleared
   * @param boss whether the cleared wave was a boss wave
   */
  record GrantCarePackage(UUID player, int wave, boolean boss) implements GameEffect {}

  /**
   * Send a fighter to a player spawn, with the class's wolves.
   *
   * @param player the player
   * @param spawn the index of the player spawn
   * @param kit the class id
   */
  record SendToArena(UUID player, int spawn, String kit) implements GameEffect {}

  /**
   * Restore the player's snapshot now.
   *
   * @param player the player
   */
  record Restore(UUID player) implements GameEffect {}

  /**
   * The player died: clear their drops and restore their snapshot once they respawn.
   *
   * @param player the player
   */
  record RestoreAfterRespawn(UUID player) implements GameEffect {}

  /**
   * Tell these players something.
   *
   * @param to the players
   * @param notice what to tell them
   */
  record Announce(List<UUID> to, Notice notice) implements GameEffect {

    public Announce {
      to = List.copyOf(to);
    }
  }

  /** Keep the arena's chunks loaded and fill the loot chests. */
  record PrepareArena() implements GameEffect {}

  /**
   * Spawn a boss.
   *
   * @param boss the boss
   */
  record SpawnBoss(BossOrder boss) implements GameEffect {}

  /**
   * Spawn mobs at the mob spawns.
   *
   * @param units the mobs
   */
  record Spawn(List<SpawnUnit> units) implements GameEffect {

    public Spawn {
      units = List.copyOf(units);
    }
  }

  /**
   * Pay a fighter crystals for clearing a wave.
   *
   * @param player the player
   * @param crystals how many
   * @param wave the wave cleared
   */
  record PayReward(UUID player, long crystals, int wave) implements GameEffect {}

  /**
   * Pay a fighter's daily crystal bonus if they have not claimed the milestone today.
   *
   * @param player the player
   * @param wave the milestone wave
   * @param crystals the flat bonus
   * @param day the reward day
   * @param at when the wave was cleared
   */
  record ClaimDailyBonus(UUID player, int wave, long crystals, LocalDate day, Instant at)
      implements GameEffect {}

  /**
   * Record how far a player got, keeping their best.
   *
   * @param player the player
   * @param name their name
   * @param wave the wave they reached
   */
  record RecordBestWave(UUID player, String name, int wave) implements GameEffect {}

  /** Remove the arena's mobs, bosses and pets, empty the loot chests and let the chunks unload. */
  record ResetArena() implements GameEffect {}
}
