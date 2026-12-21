package com.shepherdjerred.thestorm.snd.app;

import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;

/**
 * The bot cheats a lobby host turned on, independent of the skill tier. Bots on teams with no human
 * cheat; when every team has a human, every bot does. {@link Cheat#NO_HUMAN_HELPERS} instead takes
 * help away from the humans' own teams. Part of the host's {@link BotSettings}: frozen at vote
 * close and reset when the lobby empties.
 *
 * @param superhumanReflexes levers beyond their human-like best, up to each lever's cheat limit
 * @param wallhacks enemy humans within the awareness radius are known through walls and behind
 * @param statBuffs more damage dealt, less taken, Speed and a faster full bow draw
 * @param noHumanHelpers bots on a human's team neither support nor bond with them
 */
public record BotCheats(
    boolean superhumanReflexes, boolean wallhacks, boolean statBuffs, boolean noHumanHelpers) {

  /** No cheats: bots play fair. */
  public static final BotCheats NONE = new BotCheats(false, false, false, false);

  /** One cheat, in the order the host menu lists them. */
  public enum Cheat {
    SUPERHUMAN_REFLEXES(SndCopy.lobbyBotCheatSuperhuman()),
    WALLHACKS(SndCopy.lobbyBotCheatWallhacks()),
    STAT_BUFFS(SndCopy.lobbyBotCheatStatBuffs()),
    NO_HUMAN_HELPERS(SndCopy.lobbyBotCheatNoHumanHelpers());

    private final String displayName;

    Cheat(String displayName) {
      this.displayName = displayName;
    }

    public String displayName() {
      return displayName;
    }

    /** The lowercase name used in commands and analytics, such as {@code stat_buffs}. */
    public String key() {
      return name().toLowerCase(Locale.ROOT);
    }
  }

  /** Whether {@code cheat} is on. */
  public boolean on(Cheat cheat) {
    return switch (cheat) {
      case SUPERHUMAN_REFLEXES -> superhumanReflexes;
      case WALLHACKS -> wallhacks;
      case STAT_BUFFS -> statBuffs;
      case NO_HUMAN_HELPERS -> noHumanHelpers;
    };
  }

  /** These cheats with {@code cheat} turned {@code on} or off, the others unchanged. */
  public BotCheats with(Cheat cheat, boolean on) {
    return new BotCheats(
        cheat == Cheat.SUPERHUMAN_REFLEXES ? on : superhumanReflexes,
        cheat == Cheat.WALLHACKS ? on : wallhacks,
        cheat == Cheat.STAT_BUFFS ? on : statBuffs,
        cheat == Cheat.NO_HUMAN_HELPERS ? on : noHumanHelpers);
  }

  /** The cheats that are on, in menu order. */
  public List<Cheat> active() {
    return Arrays.stream(Cheat.values()).filter(this::on).toList();
  }

  /** Whether any cheat is on. */
  public boolean any() {
    return !active().isEmpty();
  }

  /** The active cheats' keys sorted by name and joined with commas; empty when none. */
  public String keys() {
    return String.join(",", active().stream().map(Cheat::key).sorted().toList());
  }
}
