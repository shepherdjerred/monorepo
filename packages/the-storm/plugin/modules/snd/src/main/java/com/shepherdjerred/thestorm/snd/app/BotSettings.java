package com.shepherdjerred.thestorm.snd.app;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import java.util.OptionalInt;

/**
 * Session preferences: an absent count is automatic sizing, and a count of zero disables bots. The
 * cheats apply only while the bot-cheats flag is on.
 */
public record BotSettings(OptionalInt count, BotDifficulty difficulty, BotCheats cheats) {
  public static final BotSettings DEFAULT =
      new BotSettings(OptionalInt.empty(), BotDifficulty.HARD, BotCheats.NONE);

  public BotSettings {
    requireNonNull(count);
    requireNonNull(difficulty);
    requireNonNull(cheats);
    if (count.isPresent() && count.getAsInt() < 0) {
      throw new IllegalArgumentException("bot count must not be negative");
    }
  }

  /** Fair bots: no cheats. */
  public BotSettings(OptionalInt count, BotDifficulty difficulty) {
    this(count, difficulty, BotCheats.NONE);
  }

  public BotSettings withCount(OptionalInt next) {
    return new BotSettings(next, difficulty, cheats);
  }

  public BotSettings withDifficulty(BotDifficulty next) {
    return new BotSettings(count, next, cheats);
  }

  public BotSettings withCheats(BotCheats next) {
    return new BotSettings(count, difficulty, next);
  }

  public String populationLabel() {
    return count.isEmpty()
        ? SndCopy.lobbyBotPopulationAuto()
        : count.getAsInt() == 0
            ? SndCopy.lobbyBotPopulationOff()
            : SndCopy.lobbyBotPopulationCount(count.getAsInt());
  }

  /** Counts bots only, reserving space for every human already admitted. */
  public int botsFor(int automaticTarget, int humans, int maximum) {
    var wanted = count.isPresent() ? count.getAsInt() : Math.max(0, automaticTarget - humans);
    return Math.min(wanted, Math.max(0, maximum - humans));
  }
}
