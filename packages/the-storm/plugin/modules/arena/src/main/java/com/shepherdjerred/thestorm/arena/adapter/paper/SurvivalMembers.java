package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.game.Member;
import com.shepherdjerred.thestorm.arena.domain.survival.Survivor;
import java.util.Locale;
import java.util.Optional;

/** Shows a survival player the way every arena shows its members. */
final class SurvivalMembers {

  private SurvivalMembers() {}

  /** The class {@code player} plays, as arenas name it. */
  static String kit(Survivor player) {
    return player.role().name().toLowerCase(Locale.ROOT);
  }

  static Member view(Survivor player, boolean spectating, int round) {
    var kit = kit(player);
    return switch (player.status()) {
      case JOINING ->
          new Member.Pending(
              player.id(), player.name(), spectating ? Member.Role.SPECTATOR : Member.Role.PLAYER);
      case LOBBY ->
          new Member.InLobby(player.id(), player.name(), Optional.of(kit), player.ready());
      case STANDING, DOWNED -> new Member.Fighter(player.id(), player.name(), kit, round);
      case WAITING, SPECTATOR -> new Member.Watcher(player.id(), player.name());
    };
  }
}
