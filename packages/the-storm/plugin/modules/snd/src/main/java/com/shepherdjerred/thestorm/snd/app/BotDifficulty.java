package com.shepherdjerred.thestorm.snd.app;

import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import java.util.Locale;

/**
 * A host-selected skill tier; personalities retain their order and individual lever offsets inside
 * it. Tiers are declared weakest first, and the host menu cycles them in this order.
 */
public enum BotDifficulty {
  EASY(SndCopy.lobbyBotDifficultyEasy(), 0.15, 0.40),
  NORMAL(SndCopy.lobbyBotDifficultyNormal(), 0.35, 0.65),
  HARD(SndCopy.lobbyBotDifficultyHard(), 0.60, 0.85),
  EXPERT(SndCopy.lobbyBotDifficultyExpert(), 0.75, 0.95),
  MASTER(SndCopy.lobbyBotDifficultyMaster(), 0.90, 1.00);

  private final String displayName;
  private final double minimum;
  private final double maximum;

  BotDifficulty(String displayName, double minimum, double maximum) {
    this.displayName = displayName;
    this.minimum = minimum;
    this.maximum = maximum;
  }

  public String displayName() {
    return displayName;
  }

  /** The lowercase tier name used in commands and analytics, such as {@code expert}. */
  public String key() {
    return name().toLowerCase(Locale.ROOT);
  }

  /** The weakest skill a bot of this tier plays at. */
  public double minimum() {
    return minimum;
  }

  /** The strongest skill a bot of this tier plays at. */
  public double maximum() {
    return maximum;
  }

  /** The tier after this one in the host menu, wrapping from the strongest to the weakest. */
  public BotDifficulty next() {
    return switch (this) {
      case EASY -> NORMAL;
      case NORMAL -> HARD;
      case HARD -> EXPERT;
      case EXPERT -> MASTER;
      case MASTER -> EASY;
    };
  }

  /** Maps a personality's base skill into the selected band. */
  public double skill(double base) {
    if (!(base >= 0 && base <= 1)) {
      throw new IllegalArgumentException("personality skill must be 0..1");
    }
    return Math.clamp(minimum + (maximum - minimum) * base, minimum, maximum);
  }
}
