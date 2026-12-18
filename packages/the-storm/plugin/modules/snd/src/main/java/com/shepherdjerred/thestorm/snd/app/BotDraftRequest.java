package com.shepherdjerred.thestorm.snd.app;

import static java.util.Objects.requireNonNull;

import java.util.Optional;
import java.util.UUID;

/** The bot population, difficulty and cheats frozen for one match's draft. */
public record BotDraftRequest(
    UUID matchId, int slots, Optional<BotDifficulty> difficulty, BotCheats cheats) {
  public BotDraftRequest {
    requireNonNull(matchId);
    requireNonNull(difficulty);
    requireNonNull(cheats);
    if (slots < 0) {
      throw new IllegalArgumentException("bot slots must not be negative");
    }
  }

  /** A draft of fair bots. */
  public BotDraftRequest(UUID matchId, int slots, Optional<BotDifficulty> difficulty) {
    this(matchId, slots, difficulty, BotCheats.NONE);
  }
}
