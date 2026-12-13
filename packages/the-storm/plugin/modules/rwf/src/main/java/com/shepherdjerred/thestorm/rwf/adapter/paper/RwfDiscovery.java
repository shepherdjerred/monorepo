package com.shepherdjerred.thestorm.rwf.adapter.paper;

import com.shepherdjerred.thestorm.core.status.GameDiscovery;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchSnapshot;

/** Discovery describes matches even when they contain no humans. */
final class RwfDiscovery {
  private RwfDiscovery() {}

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
        "snd", "Search and Destroy", "rwf join", phase + " · " + humans + " players");
  }
}
