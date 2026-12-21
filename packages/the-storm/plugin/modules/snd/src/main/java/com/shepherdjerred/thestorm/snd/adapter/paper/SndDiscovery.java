package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.core.status.GameDiscovery;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot;

/** Discovery describes matches even when they contain no humans. */
final class SndDiscovery {
  private SndDiscovery() {}

  static GameDiscovery.Game game(MatchSnapshot snapshot, boolean showcase) {
    var phase =
        switch (snapshot.phase()) {
          case LOBBY -> SndCopy.discoveryPhaseWaiting();
          case COUNTDOWN, PREPARING, PREVIEW, FREEZE -> SndCopy.discoveryPhaseStarting();
          case LIVE ->
              showcase
                  ? SndCopy.discoveryPhaseLiveShowcase()
                  : SndCopy.discoveryPhaseLiveJoinable();
          case ENDED, RESETTING -> SndCopy.discoveryPhaseFinishing();
        };
    var humans = snapshot.combatants().stream().filter(player -> !player.id().isBot()).count();
    return new GameDiscovery.Game(
        "snd", SndCopy.discoveryName(), "snd join", SndCopy.discoveryStatusLine(phase, humans));
  }
}
