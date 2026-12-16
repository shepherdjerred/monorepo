package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.core.status.GameDiscovery;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot;

/** Discovery describes matches even when they contain no humans. */
final class SndDiscovery {
  private SndDiscovery() {}

  static GameDiscovery.Game game(MatchSnapshot snapshot, boolean showcase) {
    var phase =
        switch (snapshot.phase()) {
          case LOBBY -> "Waiting";
          case COUNTDOWN, PREPARING, PREVIEW, FREEZE -> "Starting";
          case LIVE -> showcase ? "Match in progress" : "Match in progress · join the next match";
          case ENDED, RESETTING -> "Finishing";
        };
    var humans = snapshot.combatants().stream().filter(player -> !player.id().isBot()).count();
    return new GameDiscovery.Game(
        "snd", "Search and Destroy", "snd join", phase + " · " + humans + " players");
  }
}
