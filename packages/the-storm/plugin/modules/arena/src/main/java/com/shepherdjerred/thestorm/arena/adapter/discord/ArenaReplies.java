package com.shepherdjerred.thestorm.arena.adapter.discord;

import com.shepherdjerred.thestorm.arena.app.store.LeaderboardStore;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import java.util.ArrayList;
import java.util.List;

/** The text of arena slash command replies. */
final class ArenaReplies {

  private ArenaReplies() {}

  /** An arena and its best standing, if anyone has played it. */
  record Best(String arena, List<LeaderboardStore.Standing> top) {}

  static String top(String arena, List<LeaderboardStore.Standing> top) {
    if (top.isEmpty()) {
      return ArenaCopy.discordReplyTopEmpty(DiscordRelay.escape(arena));
    }
    var lines = new ArrayList<String>();
    lines.add(ArenaCopy.discordReplyTopHeader(DiscordRelay.escape(arena)));
    for (var i = 0; i < top.size(); i++) {
      var standing = top.get(i);
      lines.add(
          ArenaCopy.discordReplyTopRow(
              i + 1, DiscordRelay.escape(standing.name()), standing.wave()));
    }
    return String.join("\n", lines);
  }

  static String bests(List<Best> bests) {
    var lines = new ArrayList<String>();
    lines.add(ArenaCopy.discordReplyBestsHeader());
    for (var best : bests) {
      var escaped = DiscordRelay.escape(best.arena());
      lines.add(
          best.top().isEmpty()
              ? ArenaCopy.discordReplyBestsEmpty(escaped)
              : ArenaCopy.discordReplyBestsRow(
                  escaped,
                  DiscordRelay.escape(best.top().getFirst().name()),
                  best.top().getFirst().wave()));
    }
    return String.join("\n", lines);
  }
}
