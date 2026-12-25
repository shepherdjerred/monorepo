package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import com.shepherdjerred.thestorm.snd.domain.match.Notice;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import org.bukkit.entity.Player;

/**
 * Keeps a match's chat to what a player needs once. The lobby's hints and the recording disclosure
 * come on joining, not before every match, and the countdown is told once: the boss bar and the
 * titles carry the rest. The tab list shows the teams' sizes. Main thread only.
 */
final class MatchChat {

  private final Set<UUID> greeted = new HashSet<>();
  private final Set<UUID> countedDown = new HashSet<>();

  /** {@code player} is in the lobby: the hints, if they have just joined. */
  void entered(Player player, boolean visits, boolean recorded) {
    if (!greeted.add(player.getUniqueId())) {
      return;
    }
    Texts.info(player, SndCopy.lobbyJoinHint());
    if (visits) {
      Texts.info(player, SndCopy.lobbyVisitHint());
    }
    if (recorded) {
      Texts.info(player, Texts.RECORDING_DISCLOSURE);
    }
  }

  void left(UUID player) {
    greeted.remove(player);
    countedDown.remove(player);
  }

  /** Whether {@code notice} is worth a chat line to {@code player} now. */
  boolean tells(UUID player, Notice notice, boolean deathFeed) {
    return switch (notice.kind()) {
      case TEAM_SIZE -> false;
      case COUNTDOWN -> countedDown.add(player);
      case COUNTDOWN_CANCELLED, GAME_BEGUN -> {
        countedDown.remove(player);
        yield true;
      }
      default -> deathFeed || !Texts.DEATH_FEED.contains(notice.kind());
    };
  }
}
