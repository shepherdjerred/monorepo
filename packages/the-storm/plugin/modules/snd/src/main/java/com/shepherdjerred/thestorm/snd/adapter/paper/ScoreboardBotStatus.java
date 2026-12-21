package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;

/** Keeps lobby population and bot tier on separate sidebar lines. */
final class ScoreboardBotStatus {
  private ScoreboardBotStatus() {}

  static void add(List<Component> lines, String status) {
    // A sidebar entry holds 40 characters with its colour and line codes.
    var parts = status.split(BotPopulation.TIER_SEPARATOR, 2);
    lines.add(Component.text(parts[0], NamedTextColor.GRAY));
    if (parts.length == 2) {
      lines.add(Component.text(SndCopy.scoreboardLobbyBotTier(parts[1]), NamedTextColor.GRAY));
    }
  }
}
