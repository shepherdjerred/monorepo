package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.BotCheats;
import com.shepherdjerred.thestorm.snd.app.BotDifficulty;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import java.util.Arrays;

/** Host menu wording shared by bot settings, commands, and announcements. */
final class BotCopy {
  private BotCopy() {}

  static String describe(BotDifficulty difficulty) {
    return switch (difficulty) {
      case EASY -> SndCopy.lobbySettingsDifficultyEasyDescription();
      case NORMAL -> SndCopy.lobbySettingsDifficultyNormalDescription();
      case HARD -> SndCopy.lobbySettingsDifficultyHardDescription();
      case EXPERT -> SndCopy.lobbySettingsDifficultyExpertDescription();
      case MASTER -> SndCopy.lobbySettingsDifficultyMasterDescription();
    };
  }

  static String difficultyCycle() {
    return String.join(
        " / ", Arrays.stream(BotDifficulty.values()).map(BotDifficulty::displayName).toList());
  }

  static String describe(BotCheats.Cheat cheat) {
    return switch (cheat) {
      case SUPERHUMAN_REFLEXES -> SndCopy.lobbySettingsCheatSuperhumanDescription();
      case WALLHACKS -> SndCopy.lobbySettingsCheatWallhacksDescription();
      case STAT_BUFFS -> SndCopy.lobbySettingsCheatStatBuffsDescription();
      case NO_HUMAN_HELPERS -> SndCopy.lobbySettingsCheatNoHumanHelpersDescription();
    };
  }

  static String cheatList(BotCheats cheats) {
    return cheats.any()
        ? String.join(", ", cheats.active().stream().map(BotCheats.Cheat::displayName).toList())
        : SndCopy.lobbySettingsCheatsNone();
  }
}
